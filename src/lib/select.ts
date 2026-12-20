import {
  buildingLabour,
  buildingReceivable,
  isReceivableMold,
  moldOutstanding,
  receiptsForBuilding,
} from './compute/profit'
import type { Building, Mold, Owner, SyncedTransaction, Worker } from './types'

export function byId<T extends { id: string }>(arr: T[]): Map<string, T> {
  const m = new Map<string, T>()
  for (const x of arr) m.set(x.id, x)
  return m
}

/**
 * The building's DISPLAY name, derived live (§3) as `"{owner.name} - {location}"`.
 * There is no stored name — editing the owner's name or the location updates it
 * everywhere. Missing parts render as an em-dash so the control still reads cleanly.
 */
export function buildingName(
  building: Pick<Building, 'ownerId' | 'location'> | undefined,
  ownersById: Map<string, Owner>,
): string {
  if (!building) return '—'
  const owner = building.ownerId ? ownersById.get(building.ownerId) : undefined
  const ownerName = owner?.name?.trim() || '—'
  const location = building.location?.trim() || '—'
  return `${ownerName} - ${location}`
}

export function groupBy<T>(arr: T[], key: (t: T) => string | undefined): Map<string, T[]> {
  const m = new Map<string, T[]>()
  for (const x of arr) {
    const k = key(x)
    if (k == null) continue
    const list = m.get(k)
    if (list) list.push(x)
    else m.set(k, [x])
  }
  return m
}

/** The mold the meistri is "on": in-progress, else next not-started, else the last one. */
export function currentMold(molds: Mold[]): Mold | undefined {
  const sorted = [...molds].sort((a, b) => a.order - b.order)
  return (
    sorted.find((m) => m.workStatus === 'In Progress') ??
    sorted.find((m) => m.workStatus === 'Not Started') ??
    sorted[sorted.length - 1]
  )
}

export interface BuildingComputed {
  revenue: number
  labour: number
  margin: number
  receivable: number
  current?: Mold
  unpaidDoneAmount: number
}

export function computeBuilding(
  buildingId: string,
  molds: Mold[],
  attendance: Parameters<typeof buildingLabour>[1],
  workersById: Map<string, Worker>,
  txns: SyncedTransaction[],
): BuildingComputed {
  const revenue = receiptsForBuilding(buildingId, txns)
  const labour = buildingLabour(buildingId, attendance, workersById)
  const receivable = buildingReceivable(molds, txns)
  const unpaidDoneAmount = molds
    .filter(
      (m) =>
        (m.workStatus === 'Completed' || m.workStatus === 'Material Removed' || m.workStatus === 'Cleared') &&
        m.paymentStatus !== 'Paid',
    )
    .reduce((s, m) => s + moldOutstanding(m, txns), 0)
  return { revenue, labour, margin: revenue - labour, receivable, current: currentMold(molds), unpaidDoneAmount }
}

export { isReceivableMold, moldOutstanding }
