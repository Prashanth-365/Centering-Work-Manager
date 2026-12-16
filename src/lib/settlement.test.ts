import { describe, expect, it } from 'vitest'
import { buildUpiPayUrl, confirmedTransactions, extractVpaFromUpiUri, matchImportedPayment } from './settlement'
import type { SyncedTransaction } from './types'

const candidate = (overrides: Partial<Parameters<typeof matchImportedPayment>[0]> = {}) => ({
  id: 'pay-1', amount: 500, date: '2026-03-10', category: 'Wage', entityId: 'worker-1',
  source: 'upiInApp' as const, settlementMode: 'online' as const, status: 'provisional' as const,
  ...overrides,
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

  it('extracts VPA from UPI payment QR text only', () => {
    expect(extractVpaFromUpiUri('upi://pay?pa=ravi%40okbank&pn=Ravi')).toBe('ravi@okbank')
    expect(extractVpaFromUpiUri('https://example.com/?pa=ravi%40okbank')).toBeUndefined()
  })

  it('builds an encoded UPI pay URL in INR', () => {
    const url = new URL(buildUpiPayUrl({ vpa: 'ravi@okbank', name: 'Ravi & Sons', amount: 1250, note: 'Wage March' }))
    expect(url.protocol).toBe('upi:')
    expect(url.hostname).toBe('pay')
    expect(url.searchParams.get('pn')).toBe('Ravi & Sons')
    expect(url.searchParams.get('tn')).toBe('Wage March')
    expect(url.searchParams.get('cu')).toBe('INR')
  })
})
