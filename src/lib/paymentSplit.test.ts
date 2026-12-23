import { describe, expect, it } from 'vitest'
import { prefillFloorAllocation, splitAdvanceAmount, splitAssignedTotal, splitGroupAllocationTotal, splitRemaining, validateSplitAllocations, type FloorSplitAllocation } from './paymentSplit'

const allocation = (buildingId: string, moldId: string, outstanding: number, amount: number): FloorSplitAllocation => ({ buildingId, moldId, outstanding, amount })

describe('owner payment split allocation', () => {
  it('prefills floor outstanding clamped to the remaining payment', () => {
    expect(prefillFloorAllocation({ buildingId: 'b1', moldId: 'm1', outstanding: 10000 }, 35000).amount).toBe(10000)
    expect(prefillFloorAllocation({ buildingId: 'b2', moldId: 'm2', outstanding: 40000 }, 25000).amount).toBe(25000)
    expect(prefillFloorAllocation({ buildingId: 'b2', moldId: 'm2', outstanding: 40000 }, 0).amount).toBe(0)
  })

  it('tracks remainder while allocating across two buildings and permits exact floor clearance', () => {
    const first = allocation('b1', 'm1', 10000, 10000)
    expect(Math.max(0, first.outstanding - first.amount)).toBe(0)
    expect(splitRemaining(35000, [first])).toBe(25000)
    const second = prefillFloorAllocation({ buildingId: 'b2', moldId: 'm2', outstanding: 40000 }, splitRemaining(35000, [first]))
    expect(splitAssignedTotal([first, second])).toBe(35000)
    expect(splitRemaining(35000, [first, second])).toBe(0)
    validateSplitAllocations(35000, [first, second])
  })

  it('allows only floor outstanding to be allocated and tracks remainder as explicit advance', () => {
    expect(() => validateSplitAllocations(10000, [allocation('b1', 'm1', 5000, 10001)])).toThrow(/exceed/i)
    expect(() => validateSplitAllocations(10000, [allocation('b1', 'm1', 5000, 5001)], true)).toThrow(/outstanding/i)
    expect(validateSplitAllocations(10000, [allocation('b1', 'm1', 5000, 5000)], true)).toBeUndefined()
    expect(splitAdvanceAmount(10000, [allocation('b1', 'm1', 5000, 5000)], true)).toBe(5000)
    expect(splitAdvanceAmount(10000, [allocation('b1', 'm1', 5000, 5000)], false)).toBe(0)
    expect(() => validateSplitAllocations(10000, [allocation('b1', 'm1', 20000, 10001)], true)).toThrow(/payment total/i)
  })

  it('rejects invalid targets and non-positive amounts', () => {
    expect(() => validateSplitAllocations(100, [allocation('b1', '', 100, 100)])).toThrow(/floor/i)
    expect(() => validateSplitAllocations(100, [allocation('b1', 'm1', 100, 0)])).toThrow(/greater than zero/i)
    expect(() => validateSplitAllocations(0, [])).toThrow(/payment amount/i)
  })

  it('counts unchanged prior children with replacement allocations', () => {
    expect(splitGroupAllocationTotal([{ amount: 3000 }], [{ amount: 2000 }, { amount: 5000 }])).toBe(10000)
    expect(splitGroupAllocationTotal([{ amount: 3000 }], [{ amount: 8000 }])).toBe(11000)
  })
})
