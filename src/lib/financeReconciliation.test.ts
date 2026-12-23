import { describe, expect, it } from 'vitest'
import { reconcileImportedRows, resolveImportedEntityId, type FinanceEntityContext } from './financeReconciliation'
import type { SyncedTransaction, Worker } from './types'

const worker: Worker = {
  id: 'worker-1', name: 'Ravi', type: 'Helper', wageHistory: [], active: true,
  foodMode: 'meal', foodBreakfast: 0, foodLunch: 0, maxDaysPerWeek: 10, createdAt: 0, updatedAt: 0,
}
const context: FinanceEntityContext = { workers: [worker], aliases: [] }
const imported: SyncedTransaction = {
  id: 'bank-1', source: 'financeImport', date: '2026-03-10', amount: 500, direction: 'debit',
  subCategory: 'Wage', typeName: 'Ravi', financeCategory: 'Labor', financeSubcategory: 'Ravi',
  lastSeenAmount: 500, assignmentStatus: 'unassigned', firstSeenAt: 0, updatedAt: 0,
}
const inAppPayment = (overrides: Partial<SyncedTransaction> = {}): SyncedTransaction => ({
  id: 'pay-1', source: 'upiInApp', settlementMode: 'online', status: 'provisional', date: imported.date,
  amount: imported.amount, direction: 'debit', subCategory: 'Wage', settlementEntityId: worker.id,
  workerId: worker.id, lastSeenAmount: imported.amount, assignmentStatus: 'assigned', firstSeenAt: 0, updatedAt: 0,
  ...overrides,
})

describe('finance reconciliation entity resolution', () => {
  it('resolves an exact normalized worker name to its worker ID', () => {
    expect(resolveImportedEntityId(imported, context)).toBe(worker.id)
    expect(resolveImportedEntityId({ ...imported, financeSubcategory: 'RAVI' }, context)).toBe(worker.id)
    expect(resolveImportedEntityId({ ...imported, financeSubcategory: 'Ravi P' }, context)).toBeUndefined()
    expect(resolveImportedEntityId({ ...imported, financeSubcategory: 'Ravi!' }, context)).toBeUndefined()
  })

  it('requires an exact worker alias and valid worker target ID', () => {
    const aliasContext: FinanceEntityContext = {
      workers: [worker],
      aliases: [{ id: 'alias-1', constructionCategory: 'Wage', financeCategory: 'Labor', financeSubcategory: 'Ravi P', targetType: 'worker', targetId: worker.id }],
    }
    expect(resolveImportedEntityId({ ...imported, financeSubcategory: 'Ravi P' }, aliasContext)).toBe(worker.id)
    expect(resolveImportedEntityId({ ...imported, financeSubcategory: 'Ravi P ' }, aliasContext)).toBe(worker.id)
    expect(resolveImportedEntityId({ ...imported, financeSubcategory: 'Ravi P.' }, aliasContext)).toBeUndefined()
    expect(resolveImportedEntityId({ ...imported, financeSubcategory: 'Ravi P' }, { ...aliasContext, aliases: [{ ...aliasContext.aliases[0], targetId: 'stale-worker' }] })).toBeUndefined()
  })

  it('does not resolve ambiguous names, other expense categories, or owner receipts', () => {
    expect(resolveImportedEntityId({ ...imported, financeSubcategory: 'Ravi' }, { ...context, workers: [worker, { ...worker, id: 'worker-2' }] })).toBeUndefined()
    expect(resolveImportedEntityId({ ...imported, subCategory: 'Material' }, context)).toBeUndefined()
    expect(resolveImportedEntityId({ ...imported, subCategory: 'OwnerReceipt' }, context)).toBeUndefined()
  })

  it('keeps unresolved imported entities out of reconciliation', () => {
    const unresolved = { ...imported, financeSubcategory: 'Unknown' }
    const result = reconcileImportedRows([unresolved], [inAppPayment()], context)
    expect(result.updates).toHaveLength(0)
    expect(result.retiredIds).toHaveLength(0)
  })

  it('merges only the uniquely matching online payment after exact entity resolution', () => {
    const result = reconcileImportedRows([imported], [inAppPayment()], context)
    expect(result.updates[0]).toMatchObject({ id: imported.id, status: 'confirmed', originatedInApp: 'pay-1', workerId: worker.id })
    expect(result.retiredIds).toEqual(['pay-1'])
  })

  it('retains ambiguous candidate IDs until a unique candidate remains', () => {
    const ambiguous = { ...imported, status: 'duplicate' as const, reconciliationCandidateIds: ['pay-1', 'pay-2'] }
    const result = reconcileImportedRows([ambiguous], [inAppPayment()], context)
    expect(result.updates[0]).toMatchObject({ status: 'confirmed', originatedInApp: 'pay-1', settlementEntityId: worker.id })
    expect(result.retiredIds).toEqual(['pay-1'])
  })

  it('clears stale ambiguous state when no eligible candidates remain', () => {
    const ambiguous = { ...imported, status: 'duplicate' as const, reconciliationCandidateIds: ['pay-1', 'pay-2'] }
    const result = reconcileImportedRows([ambiguous], [inAppPayment({ status: 'failed' })], context)
    expect(result.updates[0]).toMatchObject({ status: 'confirmed', assignmentStatus: 'needsReview' })
    expect(result.updates[0].reconciliationCandidateIds).toBeUndefined()
  })

  it('does not re-open a bank row that an admin resolved as separate', () => {
    const separate = { ...imported, reconciliationReviewedSeparate: true }
    const result = reconcileImportedRows([separate], [inAppPayment()], context)
    expect(result.updates).toHaveLength(0)
    expect(result.retiredIds).toHaveLength(0)
  })

  it('does not reconcile split sources as floor-assigned payments', () => {
    const source = { ...imported, subCategory: 'OwnerReceipt', direction: 'credit' as const, splitGroupId: 'split-1', splitRole: 'source' as const, assignmentStatus: 'assigned' as const }
    const result = reconcileImportedRows([source], [inAppPayment()], context)
    expect(result.updates).toHaveLength(0)
    expect(result.retiredIds).toHaveLength(0)
  })
})
