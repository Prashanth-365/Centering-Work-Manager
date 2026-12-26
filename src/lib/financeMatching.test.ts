import { describe, expect, it } from 'vitest'
import { canAutoAssign, rankRecentBuildings, requiresFinanceReview, suggestFinanceAssignment } from './financeMatching'
import type { Building, Mold, Owner, SyncedTransaction, TransactionAlias, Worker } from './types'

const owner: Owner = { id: 'owner-1', name: 'Subba Reddy', createdAt: 0, updatedAt: 0 }
const building: Building = { id: 'building-1', ownerId: owner.id, location: 'Site A', status: 'In Progress', createdAt: 0, updatedAt: 1 }
const mold: Mold = { id: 'mold-1', buildingId: building.id, floorName: 'Ground', order: 1, workStatus: 'In Progress', paymentStatus: 'Not Billed', createdAt: 0, updatedAt: 0 }
const ownerTxn: SyncedTransaction = { id: 'txn-1', date: '2026-01-01', amount: 50000, direction: 'credit', subCategory: 'OwnerReceipt', financeCategory: 'Owner Receipts', financeSubcategory: 'Subba Reddy', lastSeenAmount: 50000, assignmentStatus: 'unassigned', firstSeenAt: 0, updatedAt: 0 }

const entities = (overrides: Partial<{ buildings: Building[]; owners: Owner[]; workers: Worker[]; molds: Mold[]; aliases: TransactionAlias[] }> = {}) => ({
  buildings: overrides.buildings ?? [building],
  owners: overrides.owners ?? [owner],
  workers: overrides.workers ?? [],
  molds: overrides.molds ?? [mold],
  aliases: overrides.aliases ?? [],
})

describe('Finance import matching', () => {
  it('matches owner receipt subcategory name to owner and single-floor active building', () => {
    const suggestion = suggestFinanceAssignment(ownerTxn, entities())
    expect(suggestion).toEqual({ buildingId: building.id, moldId: mold.id, confidence: 'exact' })
    expect(canAutoAssign(ownerTxn, suggestion)).toBe(false)
  })

  it('uses the mapped internal category even when the source category has a custom name', () => {
    const txn = { ...ownerTxn, financeCategory: 'Project Collections' }
    expect(suggestFinanceAssignment(txn, entities())).toMatchObject({ buildingId: building.id, moldId: mold.id, confidence: 'exact' })
  })

  it('does not auto-assign when multiple aliases conflict', () => {
    const alias: TransactionAlias = { id: 'alias-1', financeCategory: 'Owner Receipts', financeSubcategory: 'Subba Reddy', constructionCategory: 'OwnerReceipt', targetType: 'owner', targetId: owner.id }
    const otherOwner: Owner = { ...owner, id: 'owner-2' }
    const suggestion = suggestFinanceAssignment(ownerTxn, entities({ aliases: [alias, { ...alias, id: 'alias-2', targetId: otherOwner.id }] }))
    expect(suggestion.confidence).toBe('none')
    expect(canAutoAssign(ownerTxn, suggestion)).toBe(false)
  })

  it('leaves ambiguous and multi-floor owner receipts for review', () => {
    const secondMold: Mold = { ...mold, id: 'mold-2', floorName: 'First' }
    const suggestion = suggestFinanceAssignment(ownerTxn, entities({ molds: [mold, secondMold] }))
    expect(suggestion.confidence).toBe('none')
    expect(canAutoAssign(ownerTxn, suggestion)).toBe(false)
  })

  it('uses explicit owner aliases and rejects aliases to missing owners', () => {
    const alias: TransactionAlias = { id: 'alias-1', financeCategory: 'Owner Receipts', financeSubcategory: 'Subba Reddy', constructionCategory: 'OwnerReceipt', targetType: 'owner', targetId: owner.id }
    expect(suggestFinanceAssignment(ownerTxn, entities({ aliases: [alias] })).confidence).toBe('alias')
    expect(suggestFinanceAssignment(ownerTxn, entities({ aliases: [{ ...alias, targetId: 'missing' }] })).confidence).toBe('none')
  })

  it('only auto-assigns exact active worker names for worker categories', () => {
    const worker: Worker = { id: 'worker-1', name: 'Ravi', active: true, type: 'Helper', wageHistory: [], foodMode: 'meal', foodBreakfast: 0, foodLunch: 0, maxDaysPerWeek: 7, createdAt: 0, updatedAt: 0 }
    const txn: SyncedTransaction = { ...ownerTxn, subCategory: 'Wage', direction: 'debit', financeSubcategory: 'Ravi' }
    const suggestion = suggestFinanceAssignment(txn, entities({ workers: [worker] }))
    expect(suggestion.workerId).toBe(worker.id)
    expect(canAutoAssign(txn, suggestion)).toBe(true)
    expect(canAutoAssign({ ...txn, assignmentStatus: 'assigned' }, suggestion)).toBe(false)
  })

  it('keeps owner payments in Review even when an owner/building match is exact', () => {
    const suggestion = suggestFinanceAssignment(ownerTxn, entities())
    expect(canAutoAssign(ownerTxn, suggestion)).toBe(false)
    expect(requiresFinanceReview(ownerTxn, suggestion)).toBe(true)
  })

  it('auto-assigns general expenses without matching an entity and keeps Transport out of worker matching', () => {
    const material = { ...ownerTxn, subCategory: 'Material', direction: 'debit' as const, financeCategory: 'Site costs', financeSubcategory: 'Plywood', description: 'Ground floor sheets' }
    const transport = { ...material, subCategory: 'Transport', financeSubcategory: 'Lorry hire' }
    const noMatch = suggestFinanceAssignment(material, entities())
    expect(canAutoAssign(material, noMatch)).toBe(true)
    expect(requiresFinanceReview(material, noMatch)).toBe(false)
    expect(canAutoAssign(transport, suggestFinanceAssignment(transport, entities()))).toBe(true)
    expect(suggestFinanceAssignment(transport, entities()).workerId).toBeUndefined()
    expect(material).toMatchObject({ financeCategory: 'Site costs', financeSubcategory: 'Plywood', description: 'Ground floor sheets' })
  })

  it('keeps imported material category, subcategory, and description when applying an assignment patch', () => {
    const imported = { ...ownerTxn, subCategory: 'Material', financeCategory: 'Site costs', financeSubcategory: 'Plywood', description: 'Ground floor sheets' }
    const assignmentPatch = { assignmentStatus: 'assigned' as const }
    expect({ ...imported, ...assignmentPatch }).toMatchObject({
      assignmentStatus: 'assigned', financeCategory: 'Site costs', financeSubcategory: 'Plywood', description: 'Ground floor sheets',
    })
  })

  it('keeps unmatched worker-name payments in Review', () => {
    const txn = { ...ownerTxn, subCategory: 'Wage', direction: 'debit' as const, financeSubcategory: 'Unknown worker' }
    const suggestion = suggestFinanceAssignment(txn, entities())
    expect(canAutoAssign(txn, suggestion)).toBe(false)
    expect(requiresFinanceReview(txn, suggestion)).toBe(true)
  })

  it('ranks active and recently updated buildings first', () => {
    const old: Building = { ...building, id: 'old', status: 'Yet to Start', updatedAt: 99 }
    const recent: Building = { ...building, id: 'recent', status: 'In Progress', updatedAt: 10 }
    expect(rankRecentBuildings([old, recent], []).map((item) => item.id)).toEqual(['recent', 'old'])
  })
})
