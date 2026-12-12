import * as React from 'react'
import { orderBy, where } from 'firebase/firestore'
import { accountQuery, watchDomain, watchOne, watchSettings } from './firestoreData'
import { firestore } from './firebase'
import { defaultSettings } from './defaults'
import type { Attendance, Building, CategoryMap, Mold, OtherExpenseType, Owner, Settings, SubCategory, SyncedTransaction, Worker } from './types'
import type { DomainCollection } from './firestoreTypes'

function useCollection<T>(name: DomainCollection, constraints: Parameters<typeof accountQuery>[1] = [], fallback: T[] = []): T[] {
  const [rows, setRows] = React.useState<T[]>([])
  React.useEffect(() => {
    setRows([])
    if (!firestore) return
    return watchDomain<T>(name, setRows, () => setRows(fallback), constraints)
  }, [name, JSON.stringify(constraints)])
  return rows
}

function useDocument<T>(name: DomainCollection, id?: string): T | undefined {
  const [value, setValue] = React.useState<T | undefined>(undefined)
  React.useEffect(() => {
    if (!firestore) return
    return watchOne<T>(name, id, setValue, () => setValue(undefined))
  }, [name, id])
  return value
}

function useSettingDocument<T>(fallback: T): T {
  const [settings, setSettings] = React.useState(fallback)
  React.useEffect(() => {
    if (!firestore) return
    return watchSettings<T>((value) => setSettings(value ?? fallback), () => setSettings(fallback))
  }, [])
  return settings
}

export function useSettings() {
  return useSettingDocument<Settings>(defaultSettings())
}

// Buildings have no stored name to sort on (it's derived) — order by recent
// activity; screens that need name order sort in-memory via buildingName().
export function useBuildings() {
  return useCollection<Building>('buildings', [orderBy('updatedAt', 'desc')])
}

export function useBuilding(id?: string) {
  return useDocument<Building>('buildings', id)
}

export function useMolds(buildingId?: string) {
  return useCollection<Mold>('molds', buildingId ? [where('buildingId', '==', buildingId), orderBy('order')] : [orderBy('order')])
}

export function useAllMolds() {
  return useCollection<Mold>('molds')
}

export function useMold(id?: string) {
  return useDocument<Mold>('molds', id)
}

export function useWorkers(activeOnly = false) {
  return useCollection<Worker>('workers', [orderBy('name'), ...(activeOnly ? [where('active', '==', true)] : [])])
}

export function useWorker(id?: string) {
  return useDocument<Worker>('workers', id)
}

export function useOwners() {
  return useCollection<Owner>('owners', [orderBy('name')])
}

export function useOwner(id?: string) {
  return useDocument<Owner>('owners', id)
}

export function useAttendance() {
  return useCollection<Attendance>('attendance', [orderBy('date', 'desc')])
}

export function useAttendanceForBuilding(buildingId?: string) {
  return useCollection<Attendance>('attendance', buildingId ? [where('buildingId', '==', buildingId)] : [where('buildingId', '==', '__none__')])
}

export function useAttendanceForWorker(workerId?: string) {
  return useCollection<Attendance>('attendance', workerId ? [where('workerId', '==', workerId), orderBy('date', 'desc')] : [where('workerId', '==', '__none__')])
}

export function useAllAttendance() {
  return useCollection<Attendance>('attendance')
}

export function useTransactions() {
  return useCollection<SyncedTransaction>('syncedTransactions', [orderBy('date', 'desc')])
}

export function useReviewQueue() {
  return useCollection<SyncedTransaction>('syncedTransactions', [where('assignmentStatus', 'in', ['unassigned', 'needsReview'])])
}

export function useTransactionsForWorker(workerId?: string) {
  return useCollection<SyncedTransaction>('syncedTransactions', workerId ? [where('workerId', '==', workerId)] : [where('workerId', '==', '__none__')])
}

export function useTransactionsForBuilding(buildingId?: string) {
  return useCollection<SyncedTransaction>('syncedTransactions', buildingId ? [where('buildingId', '==', buildingId)] : [where('buildingId', '==', '__none__')])
}

export function useOtherExpenseTypes() {
  return useCollection<OtherExpenseType>('otherExpenseTypes', [orderBy('name')])
}

export function useCategoryMap() {
  return useCollection<CategoryMap>('categoryMap', [orderBy('sourceName')])
}

export function useReviewCount() {
  return useReviewQueue().length
}

/** All transactions of a given subCategory (assigned). */
export function useAssignedBySubcategory(sub: SubCategory) {
  return useCollection<SyncedTransaction>('syncedTransactions', [where('subCategory', '==', sub)])
}
