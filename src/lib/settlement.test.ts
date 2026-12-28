import { describe, expect, it } from 'vitest'
import { assignedSettledTransactions, buildUpiPayUrl, confirmedTransactions, extractVpaFromUpiUri, filterCompletedTransactions, matchImportedPayment, paymentNet } from './settlement'
import type { SyncedTransaction } from './types'

const candidate = (overrides: Partial<Parameters<typeof matchImportedPayment>[0]> = {}) => ({
  id: 'pay-1', amount: 500, date: '2026-03-10', category: 'Wage', entityId: 'worker-1',
  source: 'upiInApp' as const, settlementMode: 'online' as const, status: 'provisional' as const,
  ...overrides,
})

  it('calculates completed net using transaction direction', () => {
    expect(paymentNet([txn({ amount: 120, direction: 'credit' }), txn({ amount: 45, direction: 'debit' })])).toBe(75)
  })

const txn = (overrides: Partial<SyncedTransaction> = {}): SyncedTransaction => ({
  id: 'tx-1', date: '2026-03-10', amount: 500, direction: 'debit', subCategory: 'Wage',
  lastSeenAmount: 500, assignmentStatus: 'assigned', workerId: 'worker-1', firstSeenAt: 0, updatedAt: 0,
  source: 'manualOnline', settlementMode: 'online', status: 'provisional', ...overrides,
})

describe('settlement helpers', () => {
  it('auto-merges one provisional match on exact amount, category, entity and day', () => {
    expect(matchImportedPayment(candidate({ source: 'financeImport', status: undefined }), [candidate()]).outcome).toBe('merge')
  })

  it('flags a confirmed match as duplicate', () => {
    expect(matchImportedPayment(candidate({ source: 'financeImport', status: undefined }), [candidate({ status: 'confirmed' })]).outcome).toBe('duplicate')
  })

  it.each([
    ['amount', { amount: 501 }], ['category', { category: 'Advance' }],
    ['entity', { entityId: 'worker-2' }], ['day', { date: '2026-03-11' }],
  ])('does not match when %s differs', (_field, override) => {
    expect(matchImportedPayment(candidate({ source: 'financeImport', status: undefined }), [candidate(override)]).outcome).toBe('none')
  })

  it('does not automatically merge ambiguous matches', () => {
    expect(matchImportedPayment(candidate({ source: 'financeImport', status: undefined }), [candidate(), candidate({ id: 'pay-2' })]).outcome).toBe('ambiguous')
  })

  it('excludes cash, failed and already-linked payments', () => {
    const bank = candidate({ source: 'financeImport', status: undefined })
    expect(matchImportedPayment(bank, [candidate({ source: 'manualCash' })]).outcome).toBe('none')
    expect(matchImportedPayment(bank, [candidate({ status: 'failed' })]).outcome).toBe('none')
    expect(matchImportedPayment(bank, [candidate({ mergedBankTxnId: 'bank-1' })]).outcome).toBe('none')
  })

  it('does not match without an explicitly resolved entity ID', () => {
    expect(matchImportedPayment(candidate({ source: 'financeImport', status: undefined, entityId: undefined }), [candidate()]).outcome).toBe('none')
    expect(matchImportedPayment(candidate({ source: 'financeImport', status: undefined }), [candidate({ entityId: undefined })]).outcome).toBe('none')
  })

  it('filters non-confirmed payments out of calculation inputs, retaining legacy rows', () => {
    expect(confirmedTransactions([txn(), txn({ id: 'confirmed', status: 'confirmed' }), txn({ id: 'legacy', status: undefined })]).map((row) => row.id)).toEqual(['confirmed', 'legacy'])
  })

  it('selects assigned confirmed and legacy transactions, excluding unsettled, unassigned, and locally deleted rows', () => {
    const rows = [
      txn({ id: 'confirmed', source: 'manualCash', status: 'confirmed' }),
      txn({ id: 'legacy', status: undefined }),
      txn({ id: 'provisional', status: 'provisional' }),
      txn({ id: 'failed', status: 'failed' }),
      txn({ id: 'duplicate', status: 'duplicate' }),
      txn({ id: 'unassigned', assignmentStatus: 'unassigned', status: 'confirmed' }),
      txn({ id: 'needs-review', assignmentStatus: 'needsReview', status: 'confirmed' }),
      txn({ id: 'locally-deleted', locallyDeleted: true, status: 'confirmed' }),
      txn({ id: 'split-source', splitRole: 'source', splitGroupId: 'split-1', status: 'confirmed' }),
    ]
    expect(assignedSettledTransactions(rows).map((row) => row.id)).toEqual(['confirmed', 'legacy'])
  })

  it('returns saved cash and online-success payments in Completed while excluding provisional, failed and duplicate rows', () => {
    const savedCash = txn({ id: 'cash-payment', source: 'manualCash', settlementMode: 'cash', status: 'confirmed', createdAt: 300 })
    const savedOnlineSuccess = txn({ id: 'online-success', source: 'upiInApp', settlementMode: 'online', status: 'confirmed', createdAt: 200 })
    const provisionalOnline = txn({ id: 'online-pending', source: 'upiInApp', settlementMode: 'online', status: 'provisional', createdAt: 400 })
    const failedOnline = txn({ id: 'online-failed', source: 'upiInApp', settlementMode: 'online', status: 'failed', createdAt: 500 })
    const duplicateOnline = txn({ id: 'online-duplicate', source: 'upiInApp', settlementMode: 'online', status: 'duplicate', createdAt: 600 })
    expect(assignedSettledTransactions([savedCash, savedOnlineSuccess, provisionalOnline, failedOnline, duplicateOnline]).map((row) => row.id)).toEqual(['cash-payment', 'online-success'])
  })

  it('orders same-day payments by creation time so the newest save is in the first batch', () => {
    const firstBatch = assignedSettledTransactions([
      txn({ id: 'older-same-day', date: '2026-03-10', status: 'confirmed', createdAt: 100 }),
      txn({ id: 'newer-same-day', date: '2026-03-10', status: 'confirmed', createdAt: 200 }),
    ])
    expect(firstBatch[0].id).toBe('newer-same-day')
  })

  it('applies combined Completed filters using imported finance subcategory values', () => {
    const importedMaterial = txn({
      id: 'imported-material', subCategory: 'Material', financeCategory: 'Site Expenses',
      financeSubcategory: 'Plywood', date: '2026-03-10', settlementMode: 'cash',
    })
    const other = txn({ id: 'other', subCategory: 'OtherExpense', financeSubcategory: 'Fuel', date: '2026-03-11' })
    const rows = filterCompletedTransactions(
      [importedMaterial, other],
      { category: 'Material', subcategory: 'Plywood', type: 'Plywood', from: '2026-03-10', to: '2026-03-10', mode: 'cash' },
      new Map(),
    )
    expect(rows.map((row) => row.id)).toEqual(['imported-material'])
  })

  it('filters older transactions from the full local dataset and computes totals from every match', () => {
    const allRows = Array.from({ length: 45 }, (_, index) => txn({
      id: `payment-${index}`,
      date: index < 30 ? '2026-03-10' : '2026-02-01',
      amount: index + 1,
      direction: index % 2 === 0 ? 'credit' : 'debit',
      settlementMode: index % 2 === 0 ? 'cash' : 'online',
      status: 'confirmed',
    }))
    const filtered = filterCompletedTransactions(assignedSettledTransactions(allRows), { mode: 'online' }, new Map())
    const credit = filtered.filter((row) => row.direction === 'credit').reduce((sum, row) => sum + row.amount, 0)
    const debit = filtered.filter((row) => row.direction === 'debit').reduce((sum, row) => sum + row.amount, 0)
    expect(filtered).toHaveLength(22)
    expect(credit + debit).toBe(506)
    expect(paymentNet(filtered)).toBe(-506)
  })

  it('extracts a bare UPI ID from a UPI payment QR or plain-ID QR', () => {
    expect(extractVpaFromUpiUri('upi://pay?pa=ravi%40okbank&pn=Ravi')).toBe('ravi@okbank')
    expect(extractVpaFromUpiUri('upi://pay?pa=9999999999@slc&pn=Ravi')).toBe('9999999999@slc')
    expect(extractVpaFromUpiUri('9999999999@slc')).toBe('9999999999@slc')
    expect(extractVpaFromUpiUri('https://example.com/?pa=ravi%40okbank')).toBeUndefined()
    expect(extractVpaFromUpiUri('not a UPI ID')).toBeUndefined()
  })

  it('keeps literal @ in pa and encodes only the text parameters', () => {
    const payUrl = buildUpiPayUrl({ upiId: '9999999999@slc', name: 'Ravi Kumar', amount: 1250, note: 'Wage July' })
    expect(payUrl).toContain('pa=9999999999@slc')
    expect(payUrl).not.toContain('pa=9999999999%40slc')
    expect(payUrl).toContain('pn=Ravi%20Kumar')
    expect(payUrl).toContain('am=1250.00&cu=INR')
    expect(payUrl).toContain('tn=Wage%20July')
    expect(extractVpaFromUpiUri(payUrl)).toBe('9999999999@slc')
  })
})
