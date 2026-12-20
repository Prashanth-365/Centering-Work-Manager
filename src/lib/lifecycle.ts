import type { Building, BuildingStatus, Mold, MoldPaymentStatus, MoldWorkStatus } from './types'

export function moldStatusFromDates(
  startDate?: string,
  castDate?: string,
  removalDate?: string,
  hasAttendance = false,
): MoldWorkStatus {
  if (removalDate) return 'Material Removed'
  if (castDate) return 'Completed'
  if (startDate || hasAttendance) return 'In Progress'
  return 'Not Started'
}

export function moldStatusWithPayment(
  dates: Pick<Mold, 'startDate' | 'completedDate' | 'removedDate'>,
  hasAttendance: boolean,
  paymentStatus: MoldPaymentStatus,
): MoldWorkStatus {
  return paymentStatus === 'Paid'
    ? 'Cleared'
    : moldStatusFromDates(dates.startDate, dates.completedDate, dates.removedDate, hasAttendance)
}

export function validateMoldDates(dates: Pick<Mold, 'startDate' | 'completedDate' | 'removedDate'>): string | undefined {
  const { startDate, completedDate, removedDate } = dates
  if (completedDate && !startDate) return 'Add a start date before setting a cast date.'
  if (removedDate && !completedDate) return 'Add a cast date before setting a removal date.'
  if (startDate && completedDate && startDate > completedDate) return 'Start date must be on or before cast date.'
  if (completedDate && removedDate && completedDate > removedDate) return 'Cast date must be on or before removal date.'
  if (startDate && removedDate && startDate > removedDate) return 'Start date must be on or before removal date.'
  return undefined
}

export function buildingDatesFromMolds(
  molds: Pick<Mold, 'startDate' | 'removedDate'>[],
  overrides: { startDateOverride?: string; endDateOverride?: string } = {},
  clearedAt?: string,
): { startDate?: string; endDate?: string } {
  const starts = molds.map((mold) => mold.startDate).filter((date): date is string => !!date).sort()
  return {
    startDate: overrides.startDateOverride ?? starts[0],
    endDate: overrides.endDateOverride ?? clearedAt,
  }
}

export function buildingStatusFromMolds(
  molds: Pick<Mold, 'workStatus' | 'paymentStatus' | 'billAmount'>[],
  currentStatus?: BuildingStatus,
): BuildingStatus {
  const billedMolds = molds.filter((mold) => (mold.billAmount ?? 0) > 0)
  const allPaid = billedMolds.length > 0 && billedMolds.every((mold) => mold.paymentStatus === 'Paid')
  if (allPaid && (currentStatus === 'Completed' || currentStatus === 'Cleared' || currentStatus === 'Closed')) return 'Cleared'
  if (currentStatus === 'Completed') return 'Completed'
  const noWorkStarted = !molds.length || molds.every((mold) => mold.workStatus === 'Not Started')
  if (noWorkStarted) return 'Yet to Start'
  const allCastOrBeyond = molds.every((mold) => ['Completed', 'Material Removed', 'Cleared'].includes(mold.workStatus))
  return allCastOrBeyond ? 'On Hold' : 'In Progress'
}

export function allMoldsPaid(molds: Pick<Mold, 'paymentStatus'>[]): boolean {
  return molds.length > 0 && molds.every((mold) => mold.paymentStatus === 'Paid')
}

export function moldPaymentStatusFromAmounts(billAmount: number | undefined, received: number): MoldPaymentStatus {
  if (!billAmount) return 'Not Billed'
  if (received <= 0) return 'Billed'
  return received < billAmount ? 'Partly Paid' : 'Paid'
}

export function latestReceiptDate(transactions: { date: string; subCategory: string; buildingId?: string }[], buildingId: string): string | undefined {
  return transactions
    .filter((transaction) => transaction.subCategory === 'OwnerReceipt' && transaction.buildingId === buildingId)
    .map((transaction) => transaction.date)
    .filter(Boolean)
    .sort()
    .at(-1)
}

export function reconcileBuildingLifecycle<T extends Pick<Building, 'startDateOverride' | 'endDateOverride' | 'status'> & { id: string }>(
  building: T,
  molds: Pick<Mold, 'startDate' | 'removedDate' | 'workStatus' | 'paymentStatus'>[],
  transactions: { date: string; subCategory: string; buildingId?: string }[],
): Pick<Building, 'status' | 'startDate' | 'endDate'> {
  const clearedAt = allMoldsPaid(molds) ? latestReceiptDate(transactions, building.id) : undefined
  return {
    status: buildingStatusFromMolds(molds, building.status),
    ...buildingDatesFromMolds(molds, building, clearedAt),
  }
}
