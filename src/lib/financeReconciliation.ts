import type { SyncedTransaction, TransactionAlias, Worker } from './types'
import { reconcileImportedTransaction, type ReconciliationBankTxn } from './settlement'

export interface FinanceEntityContext {
  workers: Worker[]
  aliases: TransactionAlias[]
}

function exactId<T extends { id: string; name: string }>(name: string | undefined, values: T[]): string | undefined {
  if (!name) return undefined
  const key = name.trim().toLocaleLowerCase()
  const matches = values.filter((value) => value.name.trim().toLocaleLowerCase() === key)
  return matches.length === 1 ? matches[0].id : undefined
}

function exactText(left: string, right: string): boolean {
  return left.trim().toLocaleLowerCase() === right.trim().toLocaleLowerCase()
}

export function resolveImportedEntityId(txn: SyncedTransaction, context: FinanceEntityContext): string | undefined {
  const category = String(txn.subCategory)
  if (!['Wage', 'Advance', 'Food', 'Transport', 'Rent'].includes(category)) return undefined
  const financeCategory = txn.financeCategory ?? ''
  const financeSubcategory = txn.financeSubcategory ?? txn.typeName ?? ''
  const aliasTargets = [...new Set(context.aliases.filter((alias) =>
    alias.constructionCategory === category &&
    alias.targetType === 'worker' &&
    exactText(alias.financeCategory, financeCategory) &&
    exactText(alias.financeSubcategory, financeSubcategory),
  ).map((alias) => alias.targetId))]
  if (aliasTargets.length === 1 && context.workers.some((worker) => worker.id === aliasTargets[0])) return aliasTargets[0]
  if (aliasTargets.length > 1) return undefined
  if (aliasTargets.length === 1) return undefined

  return exactId(financeSubcategory, context.workers)
}

export function reconcileImportedRows(imported: SyncedTransaction[], inApp: SyncedTransaction[], context: FinanceEntityContext) {
  const rows = new Map(imported.map((txn) => [txn.id, txn]))
  const retiredIds = new Set<string>()
  const updates: SyncedTransaction[] = []
  for (const original of imported) {
    if (original.splitRole === 'source') continue
    if (original.source !== 'financeImport' || original.direction !== 'debit' || original.reconciliationReviewedSeparate) continue
    if (original.status === 'duplicate' && original.reconciliationCandidateIds?.length) {
      const bank: ReconciliationBankTxn = { ...original, category: String(original.subCategory), entityId: resolveImportedEntityId(original, context), source: 'financeImport' }
      const refreshed = reconcileImportedTransaction(bank, inApp)
      if (refreshed.bank === bank) {
        refreshed.bank.settlementEntityId = bank.entityId
        refreshed.bank.status = 'confirmed'
        refreshed.bank.assignmentStatus = 'needsReview'
        refreshed.bank.reconciliationCandidateIds = undefined
        refreshed.bank.originatedInApp = undefined
      }
      if (refreshed.bank.reconciliationCandidateIds?.join('|') !== original.reconciliationCandidateIds.join('|') || refreshed.bank.status !== original.status || refreshed.bank.originatedInApp !== original.originatedInApp || refreshed.bank.settlementEntityId !== original.settlementEntityId) {
        rows.set(original.id, refreshed.bank)
        updates.push(refreshed.bank)
      }
      if (refreshed.retirePaymentId && refreshed.bank.status === 'confirmed') retiredIds.add(refreshed.retirePaymentId)
      continue
    }
    if (original.status === 'duplicate' || original.originatedInApp) continue
    const entityId = resolveImportedEntityId(original, context)
    if (!entityId) continue
    const bank: ReconciliationBankTxn = {
      ...original,
      category: String(original.subCategory),
      entityId,
      source: 'financeImport',
    }
    const result = reconcileImportedTransaction(bank, inApp)
    if (result.bank !== original) {
      rows.set(original.id, result.bank)
      updates.push(result.bank)
    }
    if (result.retirePaymentId) retiredIds.add(result.retirePaymentId)
  }
  return { rows: [...rows.values()], updates, retiredIds: [...retiredIds] }
}
