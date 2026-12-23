import * as React from 'react'
import { orderBy, where, type DocumentSnapshot, type QueryConstraint } from 'firebase/firestore'
import { accountQuery, watchDomain, watchOne, watchSettings } from './firestoreData'
import { getActiveAccountId } from './accountContext'
import { firestore } from './firebase'
import { defaultSettings } from './defaults'
import type { Attendance, Building, CategoryMap, FinanceSubcategoryValue, Mold, OtherExpenseType, Owner, Settings, SubCategory, SyncedTransaction, TransactionAlias, Worker } from './types'
import type { DomainCollection } from './firestoreTypes'
import { getAssignedFinancePage } from './repo'
import { assignedSettledTransactions, pendingOnlineTransactions } from './settlement'

export function useCollectionState<T>(name: DomainCollection, constraints: Parameters<typeof accountQuery>[1] = [], fallback: T[] = []) {
  const [rows, setRows] = React.useState<T[]>([])
  const [loaded, setLoaded] = React.useState(false)
  const constraintKey = JSON.stringify(constraints)
  React.useEffect(() => {
    setRows([])
    setLoaded(false)
    if (!firestore) { setLoaded(true); return }
    return watchDomain<T>(name, (value) => { setRows(value); setLoaded(true) }, () => { setRows(fallback); setLoaded(true) }, constraints)
  }, [name, constraintKey])
  return { rows, loaded }
}

function useCollection<T>(name: DomainCollection, constraints: Parameters<typeof accountQuery>[1] = [], fallback: T[] = []): T[] {
  return useCollectionState<T>(name, constraints, fallback).rows
}

export function useProvisionalTotalForWorker(workerId?: string): number {
  return usePendingPayments(workerId).filter((txn) => ['Wage', 'Advance', 'Food'].includes(txn.subCategory)).reduce((total, txn) => total + txn.amount, 0)
}

export function useAssignedTransactionsPage(pageSize = 15, filters: QueryConstraint[] = [], filterKey = '') {
  const [rows, setRows] = React.useState<SyncedTransaction[]>([])
  const [cursor, setCursor] = React.useState<DocumentSnapshot>()
  const [hasMore, setHasMore] = React.useState(true)
  const [loading, setLoading] = React.useState(false)
  const [refreshVersion, setRefreshVersion] = React.useState(0)
  const [error, setError] = React.useState<Error>()
  const loadingRef = React.useRef(false)
  const requestId = React.useRef(0)
  const accountId = getActiveAccountId()
  const filtersRef = React.useRef(filters)
  filtersRef.current = filters
  const filterRef = React.useRef(filterKey)
  filterRef.current = filterKey
  React.useEffect(() => {
    let active = true
    const request = ++requestId.current
    const requestedFilter = filterKey
    setRows([])
    setCursor(undefined)
    setHasMore(true)
    setLoading(true)
    setError(undefined)
    loadingRef.current = true
    void getAssignedFinancePage(pageSize, undefined, filtersRef.current).then((page) => {
      if (!active || requestId.current !== request || filterRef.current !== requestedFilter) return
      setRows(page.rows)
      setCursor(page.cursor)
      setHasMore(page.hasMore)
    }).catch((cause) => {
      if (active && requestId.current === request && filterRef.current === requestedFilter) setError(cause instanceof Error ? cause : new Error('Could not load payments.'))
    }).finally(() => {
      if (active && requestId.current === request && filterRef.current === requestedFilter) { setLoading(false); loadingRef.current = false }
    })
    return () => { active = false }
  }, [filterKey, pageSize, refreshVersion, accountId])
  const refresh = React.useCallback(() => setRefreshVersion((version) => version + 1), [])
  const loadMore = React.useCallback(async () => {
    if (loadingRef.current || !hasMore) return
    loadingRef.current = true
    setLoading(true)
    setError(undefined)
    const requestedFilter = filterKey
    const requestedAccount = accountId
    try {
      const page = await getAssignedFinancePage(pageSize, cursor, filtersRef.current)
      if (filterRef.current !== requestedFilter || getActiveAccountId() !== requestedAccount) return
      setRows((current) => cursor ? [...current, ...page.rows] : page.rows)
      setCursor(page.cursor)
      setHasMore(page.hasMore)
    } catch (cause) {
      if (filterRef.current === requestedFilter && getActiveAccountId() === requestedAccount) setError(cause instanceof Error ? cause : new Error('Could not load payments.'))
    } finally {
      loadingRef.current = false
      if (filterRef.current === requestedFilter && getActiveAccountId() === requestedAccount) setLoading(false)
    }
  }, [pageSize, cursor, filterKey, hasMore, accountId])
  const retry = React.useCallback(() => {
    if (rows.length === 0) setRefreshVersion((version) => version + 1)
    else void loadMore()
  }, [rows.length, loadMore])
  return { rows, hasMore, loading, error, loadMore, refresh, retry }
}

function useDocument<T>(name: DomainCollection, id?: string): T | undefined {
  const [value, setValue] = React.useState<T | undefined>(undefined)
  React.useEffect(() => {
    if (!firestore) return
    return watchOne<T>(name, id, setValue, () => setValue(undefined))
  }, [name, id])
  return value
}

function useSettingDocument<T>(fallback: T): { value: T; loaded: boolean } {
  const [settings, setSettings] = React.useState(fallback)
  const [loaded, setLoaded] = React.useState(!firestore)
  React.useEffect(() => {
    if (!firestore) { setLoaded(true); return }
    return watchSettings<T>((value) => { setSettings(value ?? fallback); setLoaded(true) }, () => { setSettings(fallback); setLoaded(true) })
  }, [])
  return { value: settings, loaded }
}

export function useSettings() {
  return useSettingDocument<Settings>(defaultSettings()).value
}

export function useSettingsState() {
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
  return assignedSettledTransactions(useCollection<SyncedTransaction>('syncedTransactions', [orderBy('date', 'desc')]))
}

export function useAllTransactions() {
  return useCollection<SyncedTransaction>('syncedTransactions', [orderBy('date', 'desc')])
}

export function useReviewQueue() {
  return useCollection<SyncedTransaction>('syncedTransactions', [where('assignmentStatus', 'in', ['unassigned', 'needsReview'])])
    .filter((txn) => txn.status !== 'duplicate' && !txn.locallyDeleted)
}

export function useTransactionsForWorker(workerId?: string) {
  return assignedSettledTransactions(useCollection<SyncedTransaction>('syncedTransactions', workerId ? [where('workerId', '==', workerId)] : [where('workerId', '==', '__none__')]))
}

export function usePendingPayments(workerId?: string) {
  return pendingOnlineTransactions(useCollection<SyncedTransaction>('syncedTransactions', [orderBy('date', 'desc')]))
    .filter((txn) => !workerId || txn.workerId === workerId)
}

export function useDuplicatePayments() {
  return useCollection<SyncedTransaction>('syncedTransactions', [where('status', '==', 'duplicate'), orderBy('date', 'desc')])
    .filter((txn) => txn.assignmentStatus === 'needsReview')
}

export function useTransactionsForBuilding(buildingId?: string) {
  return assignedSettledTransactions(useCollection<SyncedTransaction>('syncedTransactions', buildingId ? [where('buildingId', '==', buildingId)] : [where('buildingId', '==', '__none__')]))
}

export function useOtherExpenseTypes() {
  return useCollection<OtherExpenseType>('otherExpenseTypes', [orderBy('name')])
}

export function useCategoryMap() {
  return useCollection<CategoryMap>('categoryMap', [orderBy('sourceName')])
}

export function useFinanceSubcategoryValues() {
  return useCollection<FinanceSubcategoryValue>('financeSubcategoryValues', [orderBy('value')])
}

export function useTransactionAliases() {
  return useCollection<TransactionAlias>('transactionAliases', [orderBy('financeSubcategory')])
}

export function useReviewCount() {
  return useReviewQueue().length
}

/** All transactions of a given subCategory (assigned). */
export function useAssignedBySubcategory(sub: SubCategory) {
  return useCollection<SyncedTransaction>('syncedTransactions', [where('subCategory', '==', sub)])
}
