import { normalizeCategoryName } from './constants'
import type { Building, Mold, Owner, SubCategory, SyncedTransaction, TransactionAlias, Worker } from './types'

export interface FinanceAssignmentSuggestion {
  buildingId?: string
  moldId?: string
  workerId?: string
  confidence: 'exact' | 'alias' | 'none'
  reason?: string
}

const WORKER_PAYMENT_CATEGORIES = ['Wage', 'Advance', 'Food']

export interface FinanceMatchEntities {
  buildings: Building[]
  owners: Owner[]
  workers: Worker[]
  molds: Mold[]
  aliases: TransactionAlias[]
}

export function rankRecentBuildings(buildings: Building[], molds: Mold[]): Building[] {
  return [...buildings].sort((a, b) => {
    const activeRank = (building: Building) => building.status === 'In Progress' ? 0 : building.status === 'On Hold' ? 1 : building.status === 'Yet to Start' ? 2 : 3
    return activeRank(a) - activeRank(b) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || molds.filter((m) => m.buildingId === a.id).length - molds.filter((m) => m.buildingId === b.id).length
  })
}

function normalizedMatch(a?: string, b?: string): boolean {
  return !!a && !!b && normalizeCategoryName(a) === normalizeCategoryName(b)
}

export function suggestFinanceAssignment(txn: SyncedTransaction, entities: FinanceMatchEntities): FinanceAssignmentSuggestion {
  const category = txn.financeCategory ?? ''
  const subcategory = txn.financeSubcategory ?? txn.typeName ?? ''
  const aliases = entities.aliases.filter((alias) =>
    alias.constructionCategory === txn.subCategory &&
    normalizedMatch(alias.financeCategory, category) &&
    normalizedMatch(alias.financeSubcategory, subcategory),
  )

  const ownerAliases = [...new Set(aliases.filter((alias) => alias.targetType === 'owner').map((alias) => alias.targetId))]
  const exactOwnerIds = entities.owners.filter((owner) => normalizedMatch(owner.name, subcategory)).map((owner) => owner.id)
  const ownerIds = ownerAliases.length ? ownerAliases : exactOwnerIds
  if (txn.subCategory === 'OwnerReceipt') {
    if (ownerIds.length !== 1) return { confidence: 'none', reason: ownerIds.length ? 'More than one owner matches.' : 'No exact owner match.' }
    const owner = entities.owners.find((candidate) => candidate.id === ownerIds[0])
    if (!owner) return { confidence: 'none', reason: 'The matched owner is no longer available.' }
    const ownerBuildings = entities.buildings.filter((building) => building.ownerId === owner.id && building.status !== 'Completed' && building.status !== 'Cleared' && building.status !== 'Closed')
    const singleFloor = ownerBuildings.filter((building) => entities.molds.filter((mold) => mold.buildingId === building.id).length === 1)
    if (singleFloor.length !== 1) return { confidence: 'none', reason: 'Owner receipt needs exactly one eligible single-floor building.' }
    const building = singleFloor[0]
    const mold = entities.molds.find((candidate) => candidate.buildingId === building.id)!
    return { buildingId: building.id, moldId: mold.id, confidence: ownerAliases.length ? 'alias' : 'exact' }
  }

  if (WORKER_PAYMENT_CATEGORIES.includes(txn.subCategory)) {
    const workerAliases = [...new Set(aliases.filter((alias) => alias.targetType === 'worker').map((alias) => alias.targetId))]
    const exactWorkers = entities.workers.filter((worker) => worker.active && normalizedMatch(worker.name, subcategory))
    const workerIds = workerAliases.length ? workerAliases : exactWorkers.map((worker) => worker.id)
    const worker = workerIds.length === 1 ? entities.workers.find((candidate) => candidate.id === workerIds[0] && candidate.active) : undefined
    return worker ? { workerId: worker.id, confidence: workerAliases.length ? 'alias' : 'exact' } : { confidence: 'none', reason: workerIds.length > 1 ? 'More than one worker matches.' : 'No exact active worker match.' }
  }

  return { confidence: 'none', reason: 'No entity match is required for this expense category.' }
}

export function canAutoAssign(txn: SyncedTransaction, suggestion: FinanceAssignmentSuggestion): boolean {
  if (txn.assignmentStatus !== 'unassigned') return false
  if (txn.subCategory === 'OwnerReceipt') return false
  if (WORKER_PAYMENT_CATEGORIES.includes(txn.subCategory)) return suggestion.confidence !== 'none' && !!suggestion.workerId
  return true
}

export function requiresFinanceReview(txn: SyncedTransaction, suggestion: FinanceAssignmentSuggestion): boolean {
  if (txn.assignmentStatus === 'needsReview') return true
  if (txn.assignmentStatus !== 'unassigned') return false
  return txn.subCategory === 'OwnerReceipt' || !canAutoAssign(txn, suggestion)
}

export function isFinanceCategory(value: string): value is SubCategory {
  return ['OwnerReceipt', 'Wage', 'Advance', 'Food', 'Transport', 'Rent', 'Material', 'OtherExpense'].includes(value)
}
