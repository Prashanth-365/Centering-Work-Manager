import { describe, expect, it } from 'vitest'
import { buildingReceivable, moldOutstanding, receiptsForBuilding, receiptsForMold } from './compute/profit'
import type { Mold, SyncedTransaction } from './types'

const mold: Mold = {
  id: 'mold-1', buildingId: 'building-1', floorName: 'Floor 1', order: 1,
  workStatus: 'Completed', paymentStatus: 'Partly Paid', billAmount: 1000, createdAt: 0, updatedAt: 0,
}

const ownerReceipt = (overrides: Partial<SyncedTransaction>): SyncedTransaction => ({
  id: 'receipt', date: '2026-03-10', amount: 400, direction: 'credit', subCategory: 'OwnerReceipt',
  lastSeenAmount: 400, assignmentStatus: 'assigned', firstSeenAt: 0, updatedAt: 0,
  ...overrides,
})

describe('split owner receipt calculations', () => {
  it('counts floor children for receipts and receivables without counting the source twice', () => {
    const source = ownerReceipt({ id: 'source', splitGroupId: 'group-1', splitRole: 'source', splitTotalAssigned: 400, splitRemainingAmount: 0 })
    const child = ownerReceipt({ id: 'child', splitGroupId: 'group-1', splitSourceId: 'source', splitRole: 'child', buildingId: 'building-1', moldId: 'mold-1' })

    expect(receiptsForBuilding('building-1', [source, child])).toBe(400)
    expect(receiptsForMold('mold-1', [source, child])).toBe(400)
    expect(moldOutstanding(mold, [source, child])).toBe(600)
    expect(buildingReceivable([mold], [source, child])).toBe(600)
  })
})
