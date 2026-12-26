// Reading tagged transactions from the transaction app's backup and upserting
// them into syncedTransactions — keyed on `id`, NEVER slNo (slNo
// re-sequences on backdated inserts).
//
// Two source shapes are handled:
//   1. The documented shape (§8) — e.g. a Finance app JSON export:
//      { data: { categories:[{id, name, parentId}],
//      transactions:[{id, dateTime, categoryId, subCategoryId, amount, txnType,
//      importFingerprint, tags, …}] } }. Transactions may carry numeric category
//      IDs; resolve them against this export and select using the configured tag.
//      Resolved names map to app categories through categoryMap.
//   2. A heuristic fallback for older/unknown exports (string category fields).
import { decryptFlexible } from './crypto'
import {
  DEFAULT_CATEGORY_MATCHES,
  OTHER_EXPENSE_NAME_HINTS,
  autoMatchSubCategory,
  normalizeCategoryName,
} from './constants'
import { now } from './ids'
import { getCategoryMap, getDeletedFinanceTransactionIds, getFinanceCategoryMap, getFinanceImportTag, setCategoryMap, setFinanceCategoryMap, getFinanceTransactions, upsertFinanceTransactions, getFinanceReconciliationData, reconcileFinanceTransactions } from './repo'
import { splitAssignedTotal } from './paymentSplit'
import type { SubCategory, SyncedTransaction, TxnDirection } from './types'
import { reconcileImportedRows } from './financeReconciliation'
import { withSyncStage } from './syncError'
import { getActiveAccountId, getActiveUid } from './accountContext'
import { auth } from './firebase'

const ID_KEYS = ['id', 'uuid', 'uid', 'txnId', 'transactionId']
const DATE_KEYS = ['dateTime', 'date', 'txnDate', 'transactionDate', 'createdAt', 'time', 'timestamp']
const AMOUNT_KEYS = ['amount', 'amt', 'value', 'total']
const CAT_KEYS = ['category', 'categoryName', 'cat']
const SUB_KEYS = ['subCategory', 'subcategory', 'subCat', 'sub']
const DESC_KEYS = ['description', 'note', 'notes', 'desc', 'remark', 'remarks', 'narration', 'particulars']
const DIR_KEYS = ['direction', 'txnType', 'type', 'flow', 'kind', 'drcr']
const FP_KEYS = ['importFingerprint', 'fingerprint', 'fp']
const TAGS_KEYS = ['tags', 'tag', 'labels', 'label']

/** Membership set of normalized names that auto-match to a non-default type. */
const DEFAULT_MATCH_KEYS: Record<string, true> = Object.fromEntries(
  Object.keys(DEFAULT_CATEGORY_MATCHES).map((k) => [k, true]),
)

type AnyObj = Record<string, unknown>

function pick(o: AnyObj, keys: string[]): unknown {
  for (const k of keys) if (o[k] != null) return o[k]
  return undefined
}

function strOrUndef(v: unknown): string | undefined {
  return v != null ? String(v) : undefined
}

/** Unix timestamps may be seconds or milliseconds — detect by magnitude. */
function toMillis(v: number): number {
  return v < 1e12 ? v * 1000 : v
}

function normDate(v: unknown): string {
  if (v == null) return ''
  if (typeof v === 'number') return new Date(toMillis(v)).toISOString().slice(0, 10)
  const s = String(v)
  const m = s.match(/\d{4}-\d{2}-\d{2}/)
  return m ? m[0] : s.slice(0, 10)
}

function dateTimeMs(v: unknown): number | undefined {
  if (typeof v === 'number') return toMillis(v)
  return undefined
}

function normDir(v: unknown, type: SubCategory): TxnDirection {
  const s = String(v ?? '').toLowerCase()
  if (/cred|income|receipt|received|^in$|^\+/.test(s)) return 'credit'
  if (/deb|expense|paid|payment|^out$|^-/.test(s)) return 'debit'
  // Domain fallback: only owner receipts are money IN.
  return type === 'OwnerReceipt' ? 'credit' : 'debit'
}

function normTags(v: unknown): string[] | undefined {
  if (!v) return undefined
  if (Array.isArray(v)) return (v as unknown[]).map(String).filter(Boolean)
  if (typeof v === 'string' && v.trim()) return [v.trim()]
  return undefined
}

export interface RawTxn {
  id: string
  date: string
  dateTime?: number
  amount: number
  direction: TxnDirection
  /** Provisional mapped type — re-resolved against the persisted categoryMap in decryptAndSync. */
  subCategory: SubCategory
  /** The raw source sub-category name (pre-mapping). */
  typeName?: string
  financeCategoryId?: string
  financeCategory?: string
  financeSubcategoryId?: string
  financeSubcategory?: string
  importFingerprint?: string
  description?: string
  tags?: string[]
}

// ---- documented shape (category hierarchy) --------------------------------

function parentIdOf(c: AnyObj): unknown {
  return c.parentID ?? c.parentId ?? c.parent ?? null
}

/** Names of the top-level categories (parent == null) — for diagnostics. */
function topLevelCategoryNames(cats: AnyObj[]): string[] {
  return cats
    .filter((c) => parentIdOf(c) == null)
    .map((c) => String(c.name ?? '').trim())
    .filter(Boolean)
}

const CAT_ID_KEYS = ['categoryId', 'categoryID', 'catId', 'category']
const SUBCAT_ID_KEYS = ['subCategoryId', 'subCategoryID', 'subcategoryId', 'subCatId']

/** Parse the documented {categories, transactions} shape, resolving export-local
 * category IDs to names and selecting only transactions with the configured tag. */
function extractDocumented(root: unknown, filterTag: string): RawTxn[] | null {
  const r = (root ?? {}) as AnyObj
  const data = ((r.data as AnyObj) ?? r) as AnyObj
  const categories = data.categories
  const transactions = data.transactions
  if (!Array.isArray(categories) || !Array.isArray(transactions)) return null

  const cats = categories as AnyObj[]
  // IDs are export-local; only use them to resolve names within this file.
  const nameById = new Map<string, string>()
  const categoryById = new Map<string, AnyObj>()
  for (const c of cats) {
    if (c.id != null) {
      nameById.set(String(c.id), String(c.name ?? ''))
      categoryById.set(String(c.id), c)
    }
  }

  const out: RawTxn[] = []
  for (const t of transactions as AnyObj[]) {
    const catRaw = pick(t, CAT_ID_KEYS)
    const subRaw = pick(t, SUBCAT_ID_KEYS)
    const catId = catRaw != null ? String(catRaw) : ''
    const subId = subRaw != null ? String(subRaw) : ''
    const tags = normTags(pick(t, TAGS_KEYS))
    if (!tags?.some((tag) => normalizeCategoryName(tag) === normalizeCategoryName(filterTag))) continue

    const id = strOrUndef(pick(t, ID_KEYS))
    if (!id) continue // require a stable id; never slNo
    const amount = Math.abs(Number(t.amount ?? 0)) // amount is always positive; direction is in txnType
    if (Number.isNaN(amount)) continue

    const category = catId ? categoryById.get(catId) : undefined
    const subcategory = subId ? categoryById.get(subId) : undefined
    const parent = subcategory && parentIdOf(subcategory) != null ? categoryById.get(String(parentIdOf(subcategory))) : undefined
    const categoryName = nameById.get(catId) ?? (typeof pick(t, CAT_KEYS) === 'string' ? String(pick(t, CAT_KEYS)) : undefined)
    const subcategoryName = nameById.get(subId) ?? (typeof pick(t, SUB_KEYS) === 'string' ? String(pick(t, SUB_KEYS)) : undefined)
    const topCategoryName = parent ? String(parent.name ?? '') : categoryName ?? ''
    const rawName = subcategoryName || String(pick(t, SUB_KEYS) ?? '')
    const type = autoMatchSubCategory(topCategoryName) !== 'OtherExpense' ? autoMatchSubCategory(topCategoryName) : autoMatchSubCategory(rawName)
    const dt = pick(t, DATE_KEYS)
    out.push({
      id,
      date: normDate(dt),
      dateTime: dateTimeMs(dt),
      amount,
      direction: normDir(pick(t, DIR_KEYS), type),
      subCategory: type,
      typeName: rawName || undefined,
      financeCategoryId: category?.id != null ? String(category.id) : catId || undefined,
      financeCategory: topCategoryName || undefined,
      financeSubcategoryId: subcategory?.id != null ? String(subcategory.id) : subId || undefined,
      financeSubcategory: rawName || undefined,
      importFingerprint: strOrUndef(pick(t, FP_KEYS)),
      description: strOrUndef(pick(t, DESC_KEYS)),
      tags: normTags(pick(t, TAGS_KEYS)),
    })
  }
  return out
}

// ---- heuristic fallback

function looksLikeTxn(o: unknown): boolean {
  if (!o || typeof o !== 'object') return false
  const r = o as AnyObj
  const hasAmount = AMOUNT_KEYS.some((k) => r[k] != null)
  const hasCat = CAT_KEYS.some((k) => r[k] != null) || SUB_KEYS.some((k) => r[k] != null)
  return hasAmount && hasCat
}

function findTransactions(root: unknown): AnyObj[] {
  if (Array.isArray(root) && root.some(looksLikeTxn)) return root as AnyObj[]
  if (!root || typeof root !== 'object') return []
  const r = root as AnyObj
  if (Array.isArray(r.transactions) && (r.transactions as unknown[]).some(looksLikeTxn)) {
    return r.transactions as AnyObj[]
  }
  const dexieData = (r.data as AnyObj | undefined)?.data
  if (Array.isArray(dexieData)) {
    const table = (dexieData as AnyObj[]).find((t) => (t as AnyObj).tableName === 'transactions')
    if (table && Array.isArray((table as AnyObj).rows)) return (table as AnyObj).rows as AnyObj[]
  }
  const tables = r.tables as AnyObj | undefined
  if (tables && Array.isArray(tables.transactions)) return tables.transactions as AnyObj[]
  let best: AnyObj[] = []
  const seen = new Set<unknown>()
  const walk = (node: unknown, depth: number) => {
    if (depth > 6 || node == null || typeof node !== 'object' || seen.has(node)) return
    seen.add(node)
    if (Array.isArray(node)) {
      if (node.length && node.filter(looksLikeTxn).length >= Math.max(1, node.length * 0.5)) {
        if (node.length > best.length) best = node as AnyObj[]
      }
      node.forEach((c) => walk(c, depth + 1))
      return
    }
    for (const v of Object.values(node as AnyObj)) walk(v, depth + 1)
  }
  walk(root, 0)
  return best
}

function extractHeuristic(root: unknown, filterTag: string): RawTxn[] | null {
  const arr = findTransactions(root)
  if (!arr.length) return null
  const out: RawTxn[] = []
  for (const t of arr) {
    if (!t || typeof t !== 'object') continue
    const idVal = strOrUndef(pick(t, ID_KEYS)) // accept string OR numeric ids
    if (!idVal) continue
    const tags = normTags(pick(t, TAGS_KEYS))
    if (!tags?.some((tag) => normalizeCategoryName(tag) === normalizeCategoryName(filterTag))) continue
    const amountRaw = Number(pick(t, AMOUNT_KEYS) ?? 0)
    if (Number.isNaN(amountRaw)) continue
    const rawName = String(pick(t, SUB_KEYS) ?? '')
    const type = autoMatchSubCategory(rawName)
    const dt = pick(t, DATE_KEYS)
    out.push({
      id: idVal,
      date: normDate(dt),
      dateTime: dateTimeMs(dt),
      amount: Math.abs(amountRaw),
      direction: normDir(pick(t, DIR_KEYS), type),
      subCategory: type,
      typeName: rawName || undefined,
      financeCategory: String(pick(t, CAT_KEYS) ?? '') || undefined,
      financeSubcategory: rawName || undefined,
      importFingerprint: strOrUndef(pick(t, FP_KEYS)),
      description: strOrUndef(pick(t, DESC_KEYS)),
      tags: normTags(pick(t, TAGS_KEYS)),
    })
  }
  return out
}

/** Parse decrypted plaintext → transactions carrying the configured tag. */
export function extractConstruction(plaintext: string, filterTag = 'construction'): RawTxn[] {
  let root: unknown
  try {
    root = JSON.parse(plaintext)
  } catch {
    throw new Error('Decrypted file is not valid JSON.')
  }

  // Return the tagged rows from documented exports; otherwise try the fallback parser.
  const documented = extractDocumented(root, filterTag)
  if (documented) return documented

  const heuristic = extractHeuristic(root, filterTag)
  if (heuristic) return heuristic

  if (root && typeof root === 'object') {
    const data = ((root as AnyObj).data as AnyObj | undefined) ?? root as AnyObj
    if (Array.isArray(data.transactions) && Array.isArray(data.categories)) return []
  }

  // Nothing matched — tell the user what the file actually looked like.
  throw new Error(unexpectedShapeMessage(root))
}

/** Build a helpful message describing the unrecognised file shape. */
function unexpectedShapeMessage(root: unknown): string {
  if (!root || typeof root !== 'object') {
    return 'Unexpected file shape — expected a finance export with { data: { categories, transactions } }.'
  }
  const r = root as AnyObj
  const data = (r.data as AnyObj | undefined) ?? undefined
  const topKeys = Object.keys(r)
  if (data && typeof data === 'object') {
    const dataKeys = Object.keys(data)
    const hasCats = Array.isArray(data.categories)
    const hasTxns = Array.isArray(data.transactions)
    if (!hasCats || !hasTxns) {
      return `Could not read transactions — "data" is missing ${
        !hasCats && !hasTxns ? 'categories and transactions' : !hasCats ? 'categories' : 'transactions'
      }. Keys under data: ${dataKeys.join(', ') || '(none)'}.`
    }
    return 'Found categories and transactions but no transactions with the configured import tag.'
  }
  return `Unexpected file shape — no "data" object. Top-level keys: ${
    topKeys.join(', ') || '(none)'
  }. Expected a finance export with { data: { categories, transactions } }.`
}

export interface SyncResult {
  totalTagged: number
  added: number
  flagged: number
  updated: number
  carried: number
  /** Source category names not recognised by auto-match — nudge the user to map them. */
  unmatched: string[]
}

/** Upsert by UUID. New → unassigned. Amount change on an assigned txn →
 * needsReview. Assignments carry across an id change via importFingerprint. */
export async function syncConstruction(raw: RawTxn[]): Promise<Omit<SyncResult, 'unmatched'>> {
  let added = 0
  let flagged = 0
  let updated = 0
  let carried = 0
  const [existingRows, deletedIds] = await Promise.all([
    withSyncStage('transactions.read-existing', () => getFinanceTransactions()),
    withSyncStage('transactions.read-tombstones', () => getDeletedFinanceTransactionIds(raw.map((row) => row.id))),
  ])
  const incomingIds = new Set(raw.map((r) => r.id))
  const existingById = new Map(existingRows.map((row) => [row.id, row]))
  const writes: SyncedTransaction[] = []
  const retireFingerprints: string[] = []
  for (const r of raw) {
    if (deletedIds.has(r.id)) continue
    const ts = now()
    const existing = existingById.get(r.id) ?? (r.importFingerprint
      ? existingRows.find((candidate) => candidate.splitRole === 'source' && candidate.importFingerprint === r.importFingerprint)
      : undefined)
    if (!existing) {
      const row: SyncedTransaction = { ...r, source: 'financeImport', status: 'confirmed', txnType: r.direction, lastSeenAmount: r.amount, assignmentStatus: 'unassigned', firstSeenAt: ts, updatedAt: ts }
      if (row.subCategory === 'OtherExpense' && r.typeName) {
        const hint = OTHER_EXPENSE_NAME_HINTS[normalizeCategoryName(r.typeName)]
        if (hint) row.otherExpenseType = hint
      }
      const carry = r.importFingerprint && existingRows.find((candidate) => candidate.importFingerprint === r.importFingerprint && !candidate.splitGroupId && candidate.assignmentStatus === 'assigned' && !incomingIds.has(candidate.id))
      if (carry) {
        Object.assign(row, { assignmentStatus: 'assigned', buildingId: carry.buildingId, moldId: carry.moldId, workerId: carry.workerId, materialDescription: carry.materialDescription, otherExpenseType: carry.otherExpenseType ?? row.otherExpenseType })
        retireFingerprints.push(carry.id)
        carried += 1
      }
      writes.push(row)
      added += 1
      continue
    }
    const amountChanged = existing.lastSeenAmount !== r.amount
    const row: SyncedTransaction = { ...existing, ...r, id: existing.id, source: 'financeImport', status: existing.status ?? 'confirmed', txnType: r.direction, lastSeenAmount: r.amount, updatedAt: ts }
    if (existing.splitRole === 'source' && existing.splitGroupId) {
      const childTotal = splitAssignedTotal(existingRows
        .filter((candidate) => candidate.splitGroupId === existing.splitGroupId && candidate.splitRole === 'child')
        .map((child) => ({ amount: child.amount })))
      row.splitGroupId = existing.splitGroupId
      row.splitRole = 'source'
      row.splitTotalAssigned = childTotal
      row.splitRemainingAmount = Math.max(0, row.amount - childTotal)
      row.buildingId = undefined
      row.moldId = undefined
      if (childTotal > row.amount) {
        row.assignmentStatus = 'needsReview'
        flagged += 1
      } else if (existing.assignmentStatus !== 'needsReview') {
        row.assignmentStatus = row.splitRemainingAmount <= (existing.splitAdvanceAmount ?? 0) ? 'assigned' : 'unassigned'
      }
    }
    if (existing.dateOverride !== undefined) row.date = existing.dateOverride
    if (existing.amountOverride !== undefined) row.amount = existing.amountOverride
    if (existing.descriptionOverride !== undefined) row.description = existing.descriptionOverride || undefined
    row.locallyDeleted = existing.locallyDeleted
    if (amountChanged && existing.assignmentStatus === 'assigned') { row.assignmentStatus = 'needsReview'; flagged += 1 }
    writes.push(row)
    updated += 1
  }
  const context = await withSyncStage('reconciliation.read-context', () => getFinanceReconciliationData())
  // Reconciliation merges imported rows with existing records and preserves local override properties.
  const reconciled = reconcileImportedRows(writes, context.transactions, context)
  await withSyncStage('transactions.write-import', () => upsertFinanceTransactions(reconciled.rows, retireFingerprints, reconciled.retiredIds))
  return { totalTagged: raw.length, added, flagged, updated, carried }
}

export async function reconcilePendingFinanceTransactions(): Promise<{ merged: number; duplicates: number; ambiguous: number }> {
  const context = await getFinanceReconciliationData()
  const imported = context.transactions.filter((txn) => txn.source === 'financeImport' && txn.direction === 'debit')
  const result = reconcileImportedRows(imported, context.transactions.filter((txn) => txn.source !== 'financeImport'), context)
  await reconcileFinanceTransactions(result.updates, result.retiredIds)
  return {
    merged: result.updates.filter((txn) => txn.originatedInApp && txn.status === 'confirmed').length,
    duplicates: result.updates.filter((txn) => txn.status === 'duplicate').length,
    ambiguous: result.updates.filter((txn) => txn.status === 'duplicate' && !txn.originatedInApp).length,
  }
}

/** Resolve each raw txn's type against the persisted categoryMap, seeding new
 * auto-matches so they appear in Settings → Category Mapping. Returns the names
 * that fell through to OtherExpense (i.e. weren't recognised). */
async function resolveTypes(raw: RawTxn[]): Promise<string[]> {
  const resolved = new Map<string, SubCategory>()
  const unmatched: string[] = []
  for (const r of raw) {
    const categoryName = r.financeCategory
    const leafName = r.financeSubcategory ?? r.typeName
    if (categoryName) {
      let mapped = resolved.get(categoryName)
      if (!mapped) {
          mapped = await withSyncStage('category-map.read-finance', () => getFinanceCategoryMap(categoryName))
        if (!mapped) {
          const categoryGuess = autoMatchSubCategory(categoryName)
          if (categoryGuess !== 'OtherExpense' || !leafName) {
            mapped = categoryGuess
            await withSyncStage('category-map.write-finance', () => setFinanceCategoryMap(categoryName, categoryGuess))
            if (categoryGuess === 'OtherExpense' && !(normalizeCategoryName(categoryName) in DEFAULT_MATCH_KEYS)) unmatched.push(categoryName)
          }
        }
        if (mapped) resolved.set(categoryName, mapped)
      }
      if (mapped && mapped !== 'OtherExpense') {
        r.subCategory = mapped
        continue
      }
    }
    if (leafName) {
      let mapped = resolved.get(leafName)
      if (!mapped) {
        mapped = await withSyncStage('category-map.read-legacy', () => getCategoryMap(leafName))
        if (!mapped) {
          const categoryGuess = autoMatchSubCategory(leafName)
          mapped = categoryGuess
          await withSyncStage('category-map.write-legacy', () => setCategoryMap(leafName, categoryGuess))
          if (!(normalizeCategoryName(leafName) in DEFAULT_MATCH_KEYS)) unmatched.push(leafName)
        }
        resolved.set(leafName, mapped)
      }
      r.subCategory = mapped
    }
  }
  return [...new Set(unmatched)]
}

async function resolvePlaintext(fileText: string, passphrase: string): Promise<string> {
  const trimmed = fileText.trim()
  if (!passphrase) {
    // No passphrase: accept a plain-JSON backup; reject an obviously encrypted one.
    try {
      const obj = JSON.parse(trimmed) as AnyObj
      const looksEncrypted =
        obj &&
        typeof obj === 'object' &&
        (obj.ciphertext != null || obj.cipherText != null || obj.ct != null || obj.encrypted != null)
      if (looksEncrypted) throw new Error('This backup is encrypted — enter its passphrase.')
      return trimmed
    } catch (e) {
      if (e instanceof Error && e.message.includes('encrypted')) throw e
      throw new Error('Could not read the file. If it is encrypted, enter the passphrase.')
    }
  }
  return decryptFlexible(trimmed, passphrase)
}

/** Full flow: decrypt (or read plain) in-memory only, extract, resolve, upsert. */
export async function decryptAndSync(fileText: string, passphrase: string, account: { accountId: string; uid: string; member: { role: string; active: boolean } }): Promise<SyncResult> {
  if (auth?.currentUser?.uid !== account.uid) throw new Error('Sign in again before syncing transactions.')
  if (!account.member.active || account.member.role !== 'admin') throw new Error('Only an active account administrator can sync transactions.')
  const plaintext = await resolvePlaintext(fileText, passphrase)
  if (auth.currentUser?.uid !== account.uid || getActiveUid() !== account.uid || getActiveAccountId() !== account.accountId) {
    throw new Error('Your active account changed. Reopen Sync and try again.')
  }
  const tag = await withSyncStage('settings.read-import-tag', () => getFinanceImportTag())
  const raw = extractConstruction(plaintext, tag)
  const unmatched = await resolveTypes(raw)
  const result = await syncConstruction(raw)
  return { ...result, unmatched }
}
