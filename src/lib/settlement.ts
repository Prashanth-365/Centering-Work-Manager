import type { SyncedTransaction } from './types'

export function countsAsSettled(txn: SyncedTransaction): boolean {
  return txn.status == null || txn.status === 'confirmed'
}

export interface ReconciliationBankTxn extends SyncedTransaction {
  source: 'financeImport'
  category: string
  entityId?: string
}

export function confirmedTransactions<T extends SyncedTransaction>(transactions: T[]): T[] {
  return transactions.filter(countsAsSettled)
}

/** Transactions that contribute to financial totals and completed-payment views. */
export function assignedSettledTransactions<T extends SyncedTransaction>(transactions: T[]): T[] {
  return orderCompletedTransactions(transactions.filter((txn) => txn.assignmentStatus === 'assigned' && countsAsSettled(txn) && !txn.locallyDeleted && !txn.mergedBankTxnId && txn.splitRole !== 'source'))
}

export interface CompletedTransactionFilters {
  category?: string
  subcategory?: string
  buildingId?: string
  moldId?: string
  workerId?: string
  from?: string
  to?: string
  mode?: string
  type?: string
}

export function filterCompletedTransactions<T extends SyncedTransaction>(
  transactions: T[],
  filters: CompletedTransactionFilters,
  ownerIdsByBuilding: ReadonlyMap<string, string | undefined>,
): T[] {
  return transactions.filter((txn) => {
    if (filters.category && txn.subCategory !== filters.category) return false
    if (filters.subcategory) {
      const detail = txn.subCategory === 'OwnerReceipt'
        ? (txn.buildingId ? ownerIdsByBuilding.get(txn.buildingId) : undefined)
        : ['Wage', 'Advance', 'Food'].includes(txn.subCategory)
          ? txn.workerId
          : txn.financeSubcategory ?? txn.typeName ?? txn.otherExpenseType ?? txn.materialDescription
      if (detail !== filters.subcategory) return false
    }
    if (filters.buildingId && txn.buildingId !== filters.buildingId) return false
    if (filters.moldId && txn.moldId !== filters.moldId) return false
    if (filters.workerId && txn.workerId !== filters.workerId) return false
    if (filters.from && txn.date < filters.from || filters.to && txn.date > filters.to) return false
    if (filters.mode && txn.settlementMode !== filters.mode) return false
    if (filters.type && (txn.financeSubcategory ?? txn.typeName ?? txn.otherExpenseType ?? txn.materialDescription) !== filters.type) return false
    return true
  })
}

export function orderCompletedTransactions<T extends SyncedTransaction>(transactions: T[]): T[] {
  return [...transactions].sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt ?? b.firstSeenAt ?? 0) - (a.createdAt ?? a.firstSeenAt ?? 0) || a.id.localeCompare(b.id))
}

export function paymentNet(transactions: SyncedTransaction[]): number {
  return transactions.reduce((total, transaction) => total + (transaction.direction === 'credit' ? transaction.amount : -transaction.amount), 0)
}

export function pendingOnlineTransactions(transactions: SyncedTransaction[]): SyncedTransaction[] {
  return transactions.filter((txn) => (txn.source === 'manualOnline' || txn.source === 'upiInApp') && txn.status === 'provisional')
}

export function isOnlineReconciliationCandidate(txn: SyncedTransaction): boolean {
  return (txn.source === 'manualOnline' || txn.source === 'upiInApp') &&
    txn.settlementMode === 'online' &&
    (txn.status === 'provisional' || txn.status === 'confirmed') &&
    !txn.mergedBankTxnId
}

export interface ReconciliationCandidate {
  id: string
  amount: number
  date: string
  category: string
  entityId?: string
  source: SyncedTransaction['source']
  settlementMode?: SyncedTransaction['settlementMode']
  status?: SyncedTransaction['status']
  mergedBankTxnId?: string
}

export interface ReconciliationResult {
  outcome: 'none' | 'ambiguous' | 'merge' | 'duplicate'
  candidate?: ReconciliationCandidate
  candidates: ReconciliationCandidate[]
}

export function matchImportedPayment(bank: ReconciliationCandidate, payments: ReconciliationCandidate[]): ReconciliationResult {
  if (!bank.entityId || (bank.source && bank.source !== 'financeImport')) return { outcome: 'none', candidates: [] }
  const matches = payments.filter((payment) =>
    (payment.source === 'manualOnline' || payment.source === 'upiInApp') &&
    payment.settlementMode === 'online' &&
    (payment.status === 'provisional' || payment.status === 'confirmed') &&
    !payment.mergedBankTxnId &&
    payment.amount === bank.amount &&
    payment.category === bank.category &&
    !!payment.entityId && payment.entityId === bank.entityId &&
    payment.date === bank.date,
  )
  if (matches.length === 0) return { outcome: 'none', candidates: [] }
  if (matches.length > 1) return { outcome: 'ambiguous', candidates: matches }
  const candidate = matches[0]
  return { outcome: candidate.status === 'provisional' ? 'merge' : 'duplicate', candidate, candidates: matches }
}

export function reconcileImportedTransaction(bank: ReconciliationBankTxn, payments: SyncedTransaction[]): { bank: SyncedTransaction; matchedPaymentId?: string; retirePaymentId?: string } {
  const resolvedPayments = payments.map((payment) => ({
    id: payment.id,
    amount: payment.amount,
    date: payment.date,
    category: payment.settlementEntityId ? String(payment.subCategory) : '',
    entityId: payment.settlementEntityId,
    source: payment.source,
    settlementMode: payment.settlementMode,
    status: payment.status,
    mergedBankTxnId: payment.mergedBankTxnId,
  }))
  const result = matchImportedPayment(bank, resolvedPayments)
  if (result.outcome === 'none') return { bank }
  if (result.outcome === 'ambiguous') return { bank: { ...bank, settlementEntityId: bank.entityId, status: 'duplicate', assignmentStatus: 'needsReview', reconciliationCandidateIds: result.candidates.map((candidate) => candidate.id) } }
  const payment = payments.find((item) => item.id === result.candidate?.id)
  if (!payment) return { bank }
  if (result.outcome === 'duplicate') return { bank: { ...bank, settlementEntityId: bank.entityId, status: 'duplicate', originatedInApp: payment.id, assignmentStatus: 'needsReview' }, matchedPaymentId: payment.id }
  return {
    bank: {
      ...bank,
      settlementEntityId: bank.entityId,
      status: 'confirmed',
      assignmentStatus: 'assigned',
      buildingId: payment.buildingId,
      moldId: payment.moldId,
      workerId: payment.workerId,
      materialDescription: payment.materialDescription,
      otherExpenseType: payment.otherExpenseType,
      payeeVpa: payment.payeeVpa,
      payeeName: payment.payeeName,
      originatedInApp: payment.id,
      reconciliationCandidateIds: undefined,
    },
    matchedPaymentId: payment.id,
    retirePaymentId: payment.id,
  }
}

export function extractVpaFromUpiUri(value: string): string | undefined {
  const input = value.trim()
  const isUpiId = /^[^\s@:/?&=]+@[^\s@:/?&=]+$/
  if (isUpiId.test(input)) return input
  try {
    if (!/^upi:\/\/pay(?:\?|$)/i.test(input)) return undefined
    const query = input.slice(input.indexOf('?') + 1)
    const pa = query.split('&').find((param) => param.split('=', 1)[0] === 'pa')
    const upiId = pa ? decodeURIComponent(pa.slice(pa.indexOf('=') + 1).replace(/\+/g, ' ')).trim() : undefined
    return upiId && isUpiId.test(upiId) ? upiId : undefined
  } catch {
    return undefined
  }
}

export function buildUpiPayUrl(input: { upiId: string; name: string; amount: number; note: string }): string {
  const upiId = input.upiId.trim()
  if (!/^[^\s@]+@[^\s@]+$/.test(upiId)) throw new Error('Enter a valid UPI ID.')
  if (!Number.isFinite(input.amount) || input.amount <= 0) throw new Error('Enter an amount greater than zero.')
  const textParam = (value: string) => encodeURIComponent(value.trim()).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
  return `upi://pay?pa=${upiId}&pn=${textParam(input.name)}&am=${input.amount.toFixed(2)}&cu=INR&tn=${textParam(input.note)}`
}
