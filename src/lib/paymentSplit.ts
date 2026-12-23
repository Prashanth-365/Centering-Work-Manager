export interface FloorSplitTarget {
  buildingId: string
  moldId: string
  outstanding: number
}

export interface FloorSplitAllocation extends FloorSplitTarget {
  amount: number
}

export function clampSplitPrefill(outstanding: number, remaining: number): number {
  if (!Number.isFinite(outstanding) || !Number.isFinite(remaining)) return 0
  return Math.max(0, Math.min(outstanding, remaining))
}

export function prefillFloorAllocation(target: FloorSplitTarget, remaining: number): FloorSplitAllocation {
  return { ...target, amount: clampSplitPrefill(target.outstanding, remaining) }
}

export function splitAssignedTotal(allocations: Pick<FloorSplitAllocation, 'amount'>[]): number {
  return allocations.reduce((total, allocation) => total + allocation.amount, 0)
}

export function splitRemaining(paymentAmount: number, allocations: Pick<FloorSplitAllocation, 'amount'>[]): number {
  return paymentAmount - splitAssignedTotal(allocations)
}

export function validateSplitAllocations(paymentAmount: number, allocations: FloorSplitAllocation[], explicitAdvance = false): void {
  if (!Number.isFinite(paymentAmount) || paymentAmount <= 0) throw new Error('Payment amount must be greater than zero.')
  if (allocations.some((allocation) => !allocation.buildingId || !allocation.moldId)) throw new Error('Every allocation must target a building floor.')
  if (allocations.some((allocation) => !Number.isFinite(allocation.amount) || allocation.amount <= 0)) throw new Error('Every floor allocation must be greater than zero.')
  if (allocations.some((allocation) => !Number.isFinite(allocation.outstanding) || allocation.outstanding < 0 || allocation.amount > allocation.outstanding)) throw new Error('A floor allocation cannot exceed its current outstanding balance.')
  const total = splitAssignedTotal(allocations)
  if (total > paymentAmount) throw new Error(explicitAdvance ? 'Floor allocations cannot exceed the payment total, including an explicit advance.' : 'Assigned amounts cannot exceed the payment total.')
}

export function splitAdvanceAmount(paymentAmount: number, allocations: Pick<FloorSplitAllocation, 'amount'>[], explicitAdvance: boolean): number {
  const remaining = Math.max(0, splitRemaining(paymentAmount, allocations))
  return explicitAdvance ? remaining : 0
}

export function splitGroupAllocationTotal(existing: Pick<FloorSplitAllocation, 'amount'>[], replacements: Pick<FloorSplitAllocation, 'amount'>[]): number {
  return splitAssignedTotal(existing) + splitAssignedTotal(replacements)
}
