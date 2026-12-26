import * as React from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { CheckCircle2, Filter, Inbox, Plus, RefreshCw, WandSparkles } from 'lucide-react'
import { PageHeader } from '@/components/PageHeader'
import { EmptyState } from '@/components/EmptyState'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { AssignPopup } from './AssignPopup'
import { PaymentRow } from './PaymentRow'
import { PaymentEditDialog, type PaymentEditValues } from './PaymentEditDialog'
import { PaymentDetailsDialog } from './PaymentDetailsDialog'
import { PaymentSplitEditDialog } from './PaymentSplitEditDialog'
import {
  useAllMolds,
  useBuildings,
  useOtherExpenseTypes,
  useOwners,
  useReviewQueue,
  useAllTransactions,
  usePendingPayments,
  useDuplicatePayments,
  useAssignedTransactionsPage,
  useTransactionAliases,
  useWorkers,
} from '@/lib/hooks'
import { autoAssignFinanceTransactions, deleteFinanceTransactions, reassignCompletedTransaction, updateSettlementStatus, markFinanceDuplicateResolved, resolveAmbiguousFinanceDuplicate } from '@/lib/repo'
import { reconcilePendingFinanceTransactions } from '@/lib/sync'
import { canAutoAssign, requiresFinanceReview, suggestFinanceAssignment } from '@/lib/financeMatching'
import { toast } from '@/lib/toast'
import { byId, buildingName } from '@/lib/select'
import { formatDate } from '@/lib/dates'
import { money } from '@/lib/format'
import { assignedSettledTransactions, filterCompletedTransactions, paymentNet } from '@/lib/settlement'
import type { OtherExpenseType, SyncedTransaction } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { MoneyText } from '@/components/MoneyText'
import { paymentCategoryLabel } from '@/lib/constants'

export function Payments() {
  const [params] = useSearchParams()
  const queue = useReviewQueue()
  const buildings = useBuildings()
  const owners = useOwners()
  const workers = useWorkers()
  const molds = useAllMolds()
  const otherTypes = useOtherExpenseTypes()
  const aliases = useTransactionAliases()
  const allTransactions = useAllTransactions()
  const pendingPayments = usePendingPayments()
  const duplicatePayments = useDuplicatePayments()
  const [autoAssigning, setAutoAssigning] = React.useState(false)
  const [from, setFrom] = React.useState(params.get('from') ?? '')
  const [to, setTo] = React.useState(params.get('to') ?? '')
  const [category, setCategory] = React.useState(params.get('category') ?? '')
  const [subcategory, setSubcategory] = React.useState(params.get('subcategory') ?? '')
  const [filterBuildingId, setFilterBuildingId] = React.useState(params.get('building') ?? '')
  const [filterMoldId, setFilterMoldId] = React.useState(params.get('mold') ?? '')
  const [filterWorkerId, setFilterWorkerId] = React.useState(params.get('worker') ?? '')
  const [filterType, setFilterType] = React.useState(params.get('type') ?? '')
  const [mode, setMode] = React.useState(params.get('mode') ?? '')
  const [filtersOpen, setFiltersOpen] = React.useState(false)
  const [tab, setTab] = React.useState(() => (params.get('tab') === 'assigned' || params.get('tab') === 'completed' ? 'completed' : 'review'))
  const [selectedIds, setSelectedIds] = React.useState<string[]>([])
  const [bulkDeleteOpen, setBulkDeleteOpen] = React.useState(false)
  const selectionMode = selectedIds.length > 0
  const assignedFilterKey = JSON.stringify([category, subcategory, filterBuildingId, filterMoldId, filterWorkerId, filterType, from, to, mode])
  const assignedPage = useAssignedTransactionsPage(30)
  const completedRows = React.useMemo(() => assignedSettledTransactions(assignedPage.rows), [assignedPage.rows])
  const ownerIdsByBuilding = React.useMemo(() => new Map(buildings.map((building) => [building.id, building.ownerId])), [buildings])
  const assigned = React.useMemo(() => filterCompletedTransactions(completedRows, {
    category, subcategory, buildingId: filterBuildingId, moldId: filterMoldId, workerId: filterWorkerId, from, to, mode, type: filterType,
  }, ownerIdsByBuilding), [completedRows, category, subcategory, filterBuildingId, filterMoldId, filterWorkerId, from, to, mode, filterType, ownerIdsByBuilding])
  const assignedLoading = assignedPage.loading
  const refreshAssigned = assignedPage.refresh
  const loadMoreRef = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    setSelectedIds([])
  }, [assignedFilterKey])

  React.useEffect(() => {
    const target = loadMoreRef.current
    if (!target || !assignedPage.hasMore || assignedPage.loading || tab !== 'completed') return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void assignedPage.loadMore()
    }, { rootMargin: '300px' })
    observer.observe(target)
    return () => observer.disconnect()
  }, [assignedPage.hasMore, assignedPage.loading, assignedPage.loadMore, tab])

  const buildingsById = React.useMemo(() => byId(buildings), [buildings])
  const ownersById = React.useMemo(() => byId(owners), [owners])
  const workersById = React.useMemo(() => byId(workers), [workers])
  const moldsById = React.useMemo(() => byId(molds), [molds])

  // Deep-link state (Dashboard overhead → assigned tab, filtered by category + period).
  const [popupIdx, setPopupIdx] = React.useState<number | null>(null)
  const [detailAssigned, setDetailAssigned] = React.useState<SyncedTransaction | null>(null)
  const [editingAssigned, setEditingAssigned] = React.useState<SyncedTransaction | null>(null)
  const [editingSplitChild, setEditingSplitChild] = React.useState<SyncedTransaction | null>(null)
  const splitSource = editingSplitChild?.splitSourceId
    ? allTransactions.find((transaction) => transaction.id === editingSplitChild.splitSourceId) ?? null
    : editingSplitChild?.splitGroupId
      ? allTransactions.find((transaction) => transaction.splitGroupId === editingSplitChild.splitGroupId && transaction.splitRole === 'source') ?? null
      : null
  const splitChildren = editingSplitChild?.splitGroupId
    ? allTransactions.filter((transaction) => transaction.splitGroupId === editingSplitChild.splitGroupId && transaction.splitRole === 'child')
    : []
  const [editBusy, setEditBusy] = React.useState(false)
  const [deletingAssigned, setDeletingAssigned] = React.useState<SyncedTransaction | null>(null)
  const [selectedDuplicate, setSelectedDuplicate] = React.useState<SyncedTransaction | null>(null)
  const [duplicateBusy, setDuplicateBusy] = React.useState(false)
  const classifiedQueue = React.useMemo(() => queue.map((txn) => ({
    txn,
    suggestion: suggestFinanceAssignment(txn, { buildings, owners, workers, molds, aliases }),
  })), [queue, buildings, owners, workers, molds, aliases])
  const sortedClassifiedQueue = React.useMemo(
    () => [...classifiedQueue].sort((a, b) => {
      if (a.txn.assignmentStatus !== b.txn.assignmentStatus) return a.txn.assignmentStatus === 'needsReview' ? -1 : 1
      return a.txn.date < b.txn.date ? 1 : -1
    }),
    [classifiedQueue],
  )
  const sortedQueue = React.useMemo(() => sortedClassifiedQueue.filter(({ txn, suggestion }) => requiresFinanceReview(txn, suggestion)).map(({ txn }) => txn), [sortedClassifiedQueue])
  const reviewCount = sortedQueue.length + pendingPayments.length + duplicatePayments.length
  const safeAssignments = React.useMemo(() => sortedClassifiedQueue.flatMap(({ txn, suggestion }) =>
    canAutoAssign(txn, suggestion) ? [{ id: txn.id, patch: { buildingId: suggestion.buildingId, moldId: suggestion.moldId, workerId: suggestion.workerId } }] : [],
  ), [sortedClassifiedQueue])

  async function autoAssignSafeMatches() {
    if (!safeAssignments.length || autoAssigning) return
    setAutoAssigning(true)
    try {
      const count = await autoAssignFinanceTransactions(safeAssignments)
      refreshAssigned()
      toast.success(`${count} transaction${count === 1 ? '' : 's'} auto-assigned.`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Auto-assign failed.')
    } finally {
      setAutoAssigning(false)
    }
  }

  async function saveAssignedEdit(values: PaymentEditValues) {
    if (!editingAssigned) return
    setEditBusy(true)
    try {
      await reassignCompletedTransaction(editingAssigned.id, values)
      setEditingAssigned(null)
      refreshAssigned()
      toast.success('Payment updated.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not update payment.')
    } finally {
      setEditBusy(false)
    }
  }

  function toggleSelected(id: string) {
    setSelectedIds((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id])
  }

  async function deleteSelectedPayments() {
    if (!selectedIds.length) return
    try {
      await deleteFinanceTransactions(selectedIds)
      setSelectedIds([])
      setBulkDeleteOpen(false)
      refreshAssigned()
      toast.success(`${selectedIds.length} payment${selectedIds.length === 1 ? '' : 's'} deleted.`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not delete selected payments.')
    }
  }

  async function resolveDuplicate(action: () => Promise<void>, successMessage: string) {
    setDuplicateBusy(true)
    try {
      await action()
      setSelectedDuplicate(null)
      toast.success(successMessage)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not resolve payment.')
    } finally {
      setDuplicateBusy(false)
    }
  }

  // Re-apply when the URL params change (e.g. navigating in again from the dashboard).
  React.useEffect(() => {
    if (params.get('tab') === 'assigned' || params.get('tab') === 'completed') setTab('completed')
    if (params.get('category') != null) setCategory(params.get('category') ?? '')
    if (params.get('subcategory') != null) setSubcategory(params.get('subcategory') ?? '')
    if (params.get('building') != null) setFilterBuildingId(params.get('building') ?? '')
    if (params.get('mold') != null) setFilterMoldId(params.get('mold') ?? '')
    if (params.get('worker') != null) setFilterWorkerId(params.get('worker') ?? '')
    if (params.get('type') != null) setFilterType(params.get('type') ?? '')
    if (params.get('from') != null) setFrom(params.get('from') ?? '')
    if (params.get('to') != null) setTo(params.get('to') ?? '')
  }, [params])

  const categoryOptions = [
    { value: 'OwnerReceipt', label: paymentCategoryLabel('OwnerReceipt') },
    { value: 'Wage', label: paymentCategoryLabel('Wage') }, { value: 'Advance', label: 'Advance' },
    { value: 'Food', label: 'Food' }, { value: 'Transport', label: 'Transport' },
    { value: 'Rent', label: 'Rent' }, { value: 'Material', label: 'Material' },
    { value: 'OtherExpense', label: 'Other' },
  ]
  const selectedCategory = category
  const filteredAssigned = assigned

  const subcategoryOptions = React.useMemo(() => {
    const categoryRows = completedRows.filter((t) => !category || t.subCategory === category)
    if (category === 'OwnerReceipt') return [...new Map(categoryRows.flatMap((t) => { const ownerId = t.buildingId ? buildingsById.get(t.buildingId)?.ownerId : undefined; const owner = ownerId ? ownersById.get(ownerId) : undefined; return owner ? [[owner.id, { value: owner.id, label: owner.name }] as const] : [] })).values()]
    if (['Wage', 'Advance', 'Food'].includes(category)) return [...new Map(categoryRows.filter((t) => t.workerId).map((t) => [t.workerId!, { value: t.workerId!, label: workersById.get(t.workerId!)?.name ?? 'Worker' }])).values()]
    return [...new Set(categoryRows.map((t) => t.financeSubcategory ?? t.typeName ?? t.otherExpenseType ?? t.materialDescription).filter((value): value is string => !!value))].map((value) => ({ value, label: value }))
  }, [completedRows, category, buildingsById, ownersById, workersById])

  const selectedOwnerBuildings = React.useMemo(() => buildings.filter((building) => selectedCategory !== 'OwnerReceipt' || !subcategory || building.ownerId === subcategory), [buildings, selectedCategory, subcategory])
  const availableMolds = React.useMemo(() => molds.filter((mold) => !filterBuildingId || mold.buildingId === filterBuildingId), [molds, filterBuildingId])
  const availableWorkers = React.useMemo(() => workers.filter((worker) => !selectedCategory || !['Wage', 'Advance', 'Food'].includes(selectedCategory) || completedRows.some((txn) => txn.subCategory === selectedCategory && txn.workerId === worker.id)), [workers, completedRows, selectedCategory])

  function targetLabel(t: SyncedTransaction): string {
    if (t.buildingId) {
      const b = buildingName(buildingsById.get(t.buildingId), ownersById)
      const m = t.moldId ? moldsById.get(t.moldId)?.floorName : undefined
      return m ? `${b} · ${m}` : b
    }
    if (t.workerId) return workersById.get(t.workerId)?.name ?? 'Worker'
    if (t.materialDescription) return [t.financeCategory, t.financeSubcategory ?? t.typeName, t.materialDescription].filter(Boolean).join(' · ')
    if (t.otherExpenseType) return [t.financeCategory, t.financeSubcategory ?? t.typeName, t.otherExpenseType].filter(Boolean).join(' · ')
    return [t.financeCategory, t.financeSubcategory].filter(Boolean).join(' · ') || paymentCategoryLabel(t.subCategory)
  }

  const total = paymentNet(filteredAssigned)
  const [reconciling, setReconciling] = React.useState(false)
  const completedLoadErrorCode = assignedPage.error && 'code' in assignedPage.error && typeof assignedPage.error.code === 'string'
    ? assignedPage.error.code
    : undefined

  async function runReconciliation() {
    setReconciling(true)
    try {
      const result = await reconcilePendingFinanceTransactions()
      toast.success(`Reconciliation: ${result.merged} merged, ${result.duplicates} duplicate review, ${result.ambiguous} ambiguous.`)
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Reconciliation failed.') }
    finally { setReconciling(false) }
  }

  return (
    <>
      <PageHeader
        title="Payments"
        subtitle={reviewCount > 0 ? `${reviewCount} to review` : 'Completed payments'}
        actions={
          <div className="flex gap-2">
            <Button asChild size="sm" variant="secondary">
              <Link to="/payments/sync">
                <RefreshCw className="size-4" />
                Sync
              </Link>
            </Button>
            <Button asChild size="sm"><Link to="/payments/new"><Plus className="size-4"/>Payment</Link></Button>
          </div>
        }
      />
      <div className="p-4">
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="review">
              Review
              {reviewCount > 0 && (
                <span className="ml-1 rounded-full bg-destructive px-1.5 text-[10px] font-bold text-destructive-foreground">
                  {reviewCount}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="completed">Completed ({assigned.length})</TabsTrigger>
          </TabsList>

          <TabsContent value="review" className="space-y-2.5">
            {safeAssignments.length > 0 && <Button variant="secondary" className="w-full" disabled={autoAssigning} onClick={autoAssignSafeMatches}><WandSparkles />Auto-assign {safeAssignments.length} safe match{safeAssignments.length === 1 ? '' : 'es'}</Button>}
            {sortedQueue.length === 0 && pendingPayments.length === 0 && duplicatePayments.length === 0 ? (
              <EmptyState
                icon={CheckCircle2}
                title="Nothing to review"
                description="Sync your transaction app to pull in entries with the configured import tag."
                action={
                  <Button asChild variant="secondary">
                    <Link to="/payments/sync">
                      <RefreshCw className="size-4" />
                      Sync now
                    </Link>
                  </Button>
                }
              />
            ) : (
              <>
                {pendingPayments.length > 0 && <section className="space-y-2"><h3 className="text-sm font-semibold">Awaiting confirmation ({pendingPayments.length})</h3>{pendingPayments.map((txn) => <div key={txn.id} className="flex items-center justify-between gap-2 rounded-lg border p-3"><div><p className="text-sm font-medium">{paymentCategoryLabel(txn.subCategory)} · {txn.payeeName ?? txn.workerId ?? 'Payment'}</p><p className="text-xs text-muted-foreground">{formatDate(txn.date)} · <MoneyText value={txn.amount} kind="paid" /> · awaiting confirmation</p></div><Button size="sm" onClick={() => void updateSettlementStatus(txn.id, 'confirmed').then(() => { refreshAssigned(); toast.success('Payment confirmed.') }).catch((error) => toast.error(error instanceof Error ? error.message : 'Could not confirm payment.'))}>Confirm</Button></div>)}</section>}
                {duplicatePayments.length > 0 && <section className="space-y-2"><h3 className="text-sm font-semibold">Duplicates / ambiguous imports ({duplicatePayments.length})</h3>{duplicatePayments.map((txn) => <button key={txn.id} type="button" className="w-full rounded-lg border p-3 text-left" onClick={() => setSelectedDuplicate(txn)}><p className="text-sm font-medium">{paymentCategoryLabel(txn.subCategory)} · <MoneyText value={txn.amount} kind={txn.direction === 'credit' ? 'received' : 'paid'} /></p><p className="text-xs text-muted-foreground">{formatDate(txn.date)} · {txn.reconciliationCandidateIds?.length ? 'Choose the matching payment' : 'Possible duplicate — resolve manually'}</p></button>)}</section>}
                {sortedQueue.length > 0 && <section className="space-y-2"><h3 className="text-sm font-semibold">Imported transactions to assign ({sortedQueue.length})</h3>{sortedQueue.map((t, i) => (
                  <div key={t.id} className="relative">
                    <PaymentRow transaction={t} location={targetLabel(t)} onClick={() => setPopupIdx(i)} />
                    {t.assignmentStatus === 'needsReview' && <Badge className="pointer-events-none absolute right-3 top-2" variant="warning">Changed</Badge>}
                  </div>
                ))}</section>}
                {popupIdx !== null && (
                  <AssignPopup
                    txn={sortedQueue[popupIdx]}
                    index={popupIdx}
                    total={sortedQueue.length}
                    buildings={buildings}
                    owners={owners}
                    workers={workers}
                    molds={molds}
                    otherTypes={otherTypes}
                    aliases={aliases}
                    onClose={() => setPopupIdx(null)}
                    onPrevious={() => setPopupIdx((current) => current === null ? null : Math.max(0, current - 1))}
                    onDelete={() => {
                      const next = popupIdx + 1
                      if (next < sortedQueue.length) setPopupIdx(next)
                      else setPopupIdx(null)
                    }}
                    onNext={() => {
                      const next = popupIdx + 1
                      if (next < sortedQueue.length) setPopupIdx(next)
                      else setPopupIdx(null)
                    }}
                  />
                )}
              </>
            )}
          </TabsContent>

          <TabsContent value="completed" className="space-y-3">
            <Button className="w-full" variant="outline" disabled={reconciling} onClick={() => void runReconciliation()}>{reconciling ? 'Reconciling…' : 'Reconcile imported transactions'}</Button>
                {completedRows.length === 0 && assignedPage.error ? (
                  <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm"><p>Could not load completed payments. The saved data has not been confirmed as empty.</p><p className="mt-2 text-xs font-medium">Firestore error: {completedLoadErrorCode ?? 'unknown code'}</p><pre className="mt-1 whitespace-pre-wrap break-words text-xs">{assignedPage.error.message}</pre><Button variant="outline" size="sm" className="mt-2" onClick={assignedPage.retry}>Retry</Button></div>
                ) : (
              <>
                <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
                  <label className="min-w-0 text-[10px] text-muted-foreground">Category
                    <Select value={category || 'all'} onValueChange={(value) => { setCategory(value === 'all' ? '' : value); setSubcategory(''); setFilterBuildingId(''); setFilterMoldId(''); setFilterWorkerId(''); setFilterType('') }}>
                      <SelectTrigger className="mt-1 h-10 px-2 text-xs"><SelectValue /></SelectTrigger>
                      <SelectContent><SelectItem value="all">All</SelectItem>{categoryOptions.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
                    </Select>
                  </label>
                  <label className="min-w-0 text-[10px] text-muted-foreground">Subcategory
                    <Select value={subcategory || 'all'} onValueChange={(value) => setSubcategory(value === 'all' ? '' : value)} disabled={!category}>
                      <SelectTrigger className="mt-1 h-10 px-2 text-xs"><SelectValue placeholder="Choose" /></SelectTrigger>
                      <SelectContent><SelectItem value="all">All</SelectItem>{subcategoryOptions.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
                    </Select>
                  </label>
                  <Button type="button" variant="outline" size="icon" aria-label="Advanced filters" onClick={() => setFiltersOpen(true)}><Filter className="size-4" /></Button>
                </div>
                <Dialog open={filtersOpen} onOpenChange={setFiltersOpen}>
                  <DialogContent>
                    <DialogHeader><DialogTitle>Advanced filters</DialogTitle></DialogHeader>
                    <div className="space-y-3">
                      {category === 'OwnerReceipt' && <>
                        <label className="block text-xs text-muted-foreground">Building<Select value={filterBuildingId || 'all'} onValueChange={(value) => { setFilterBuildingId(value === 'all' ? '' : value); setFilterMoldId('') }}><SelectTrigger className="mt-1"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All buildings</SelectItem>{selectedOwnerBuildings.map((building) => <SelectItem key={building.id} value={building.id}>{buildingName(building, ownersById)}</SelectItem>)}</SelectContent></Select></label>
                        <label className="block text-xs text-muted-foreground">Floor<Select value={filterMoldId || 'all'} onValueChange={(value) => setFilterMoldId(value === 'all' ? '' : value)} disabled={!filterBuildingId}><SelectTrigger className="mt-1"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All floors</SelectItem>{availableMolds.map((mold) => <SelectItem key={mold.id} value={mold.id}>{mold.floorName}</SelectItem>)}</SelectContent></Select></label>
                      </>}
                      {['Wage', 'Advance', 'Food'].includes(category) && <label className="block text-xs text-muted-foreground">Worker<Select value={filterWorkerId || 'all'} onValueChange={(value) => setFilterWorkerId(value === 'all' ? '' : value)}><SelectTrigger className="mt-1"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All workers</SelectItem>{availableWorkers.map((worker) => <SelectItem key={worker.id} value={worker.id}>{worker.name}</SelectItem>)}</SelectContent></Select></label>}
                      {['Material', 'Transport', 'OtherExpense'].includes(category) && <label className="block text-xs text-muted-foreground">Type<Input value={filterType} onChange={(event) => setFilterType(event.target.value)} placeholder="All types" className="mt-1" /></label>}
                      <div className="grid grid-cols-2 gap-3"><label className="text-xs text-muted-foreground">From<Input type="date" value={from} onChange={(event) => setFrom(event.target.value)} className="mt-1" /></label><label className="text-xs text-muted-foreground">To<Input type="date" value={to} onChange={(event) => setTo(event.target.value)} className="mt-1" /></label></div>
                      <label className="block text-xs text-muted-foreground">Mode<Select value={mode || 'all'} onValueChange={(value) => setMode(value === 'all' ? '' : value)}><SelectTrigger className="mt-1"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All modes</SelectItem><SelectItem value="cash">Cash</SelectItem><SelectItem value="online">Online</SelectItem></SelectContent></Select></label>
                      <div className="flex gap-2"><Button type="button" variant="outline" className="flex-1" onClick={() => { setFrom(''); setTo(''); setMode(''); setFilterBuildingId(''); setFilterMoldId(''); setFilterWorkerId(''); setFilterType('') }}>Clear filters</Button><Button type="button" className="flex-1" onClick={() => setFiltersOpen(false)}>Done</Button></div>
                    </div>
                  </DialogContent>
                </Dialog>
                <div className="flex items-center justify-between rounded-xl border bg-muted/30 px-3.5 py-3">
                  <div><p className="text-xs text-muted-foreground">Loaded payments</p><p className="text-sm font-semibold">{filteredAssigned.length}{assignedPage.hasMore ? '+' : ''}</p></div>
                  <div className="text-right"><p className="text-xs text-muted-foreground">Loaded net</p><MoneyText value={total} signed kind={total > 0 ? 'received' : 'paid'} className="text-sm" /></div>
                </div>
                {selectionMode && <div className="sticky top-2 z-10 flex items-center justify-between rounded-xl border bg-card p-3 shadow-card"><span className="text-sm font-medium">{selectedIds.length} selected</span><div className="flex gap-2"><Button variant="ghost" size="sm" onClick={() => setSelectedIds([])}>Cancel</Button><Button variant="destructive" size="sm" onClick={() => setBulkDeleteOpen(true)}>Delete selected</Button></div></div>}
                {assignedLoading && assigned.length === 0 && <p className="py-4 text-center text-sm text-muted-foreground">Loading assigned payments…</p>}
                {assignedPage.error && completedRows.length > 0 && <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm"><p>Could not load more completed payments.</p><p className="mt-2 text-xs font-medium">Firestore error: {completedLoadErrorCode ?? 'unknown code'}</p><pre className="mt-1 whitespace-pre-wrap break-words text-xs">{assignedPage.error.message}</pre><Button variant="outline" size="sm" className="mt-2" onClick={assignedPage.retry}>Retry</Button></div>}

                {filteredAssigned.length === 0 && !assignedPage.hasMore && !assignedLoading ? (
                  completedRows.length === 0 ? (
                    <EmptyState icon={Inbox} title="No assigned payments yet" />
                  ) : (
                    <EmptyState icon={Inbox} title="No matches" description="Try adjusting the date range or categories." />
                  )
                ) : filteredAssigned.length === 0 && (assignedPage.hasMore || assignedLoading) ? (
                  <p className="py-4 text-center text-sm text-muted-foreground">Searching older payments for matches…</p>
                ) : filteredAssigned.length > 0 ? (
                  <div className="space-y-2">
                    {filteredAssigned.map((transaction) => (
                      <PaymentRow
                        key={transaction.id}
                        transaction={transaction}
                        location={targetLabel(transaction)}
                        selected={selectedIds.includes(transaction.id)}
                        onClick={() => selectionMode ? toggleSelected(transaction.id) : setDetailAssigned(transaction)}
                        onLongPress={() => setSelectedIds((current) => current.includes(transaction.id) ? current : [...current, transaction.id])}
                      />
                    ))}
                  </div>
                ) : null}
                <div ref={loadMoreRef} className="h-1" />
                {assignedLoading && assigned.length > 0 && <p className="py-2 text-center text-xs text-muted-foreground">Loading more…</p>}
                {!assignedPage.hasMore && filteredAssigned.length > 0 && <p className="py-2 text-center text-xs text-muted-foreground">All matching payments loaded</p>}
              </>
            )}
          </TabsContent>
        </Tabs>
        <PaymentDetailsDialog
          transaction={detailAssigned}
          location={detailAssigned ? targetLabel(detailAssigned) : ''}
          onClose={() => setDetailAssigned(null)}
          onEdit={() => { if (detailAssigned) setEditingAssigned(detailAssigned); setDetailAssigned(null) }}
          onEditSplit={() => { if (detailAssigned?.splitRole === 'child') setEditingSplitChild(detailAssigned); setDetailAssigned(null) }}
          onDelete={() => { if (detailAssigned) setDeletingAssigned(detailAssigned); setDetailAssigned(null) }}
        />
        <PaymentSplitEditDialog source={splitSource} children={splitChildren} transactions={allTransactions} buildings={buildings} owners={owners} molds={molds} onClose={() => setEditingSplitChild(null)} onSaved={refreshAssigned} />
        <PaymentEditDialog transaction={editingAssigned} buildings={buildings} owners={owners} workers={workers} molds={molds} otherTypes={otherTypes} busy={editBusy} onClose={() => setEditingAssigned(null)} onSave={(values) => void saveAssignedEdit(values)} />
        <ConfirmDialog open={!!deletingAssigned} onOpenChange={(open) => { if (!open) setDeletingAssigned(null) }} title="Delete this payment?" description="The payment will be removed from financial totals and the building receivable will be recalculated." onConfirm={() => { void (async () => { if (!deletingAssigned) return; try { await deleteFinanceTransactions([deletingAssigned.id]); setDeletingAssigned(null); refreshAssigned(); toast.success('Payment deleted.') } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not delete payment.') } })() }} />
        <ConfirmDialog open={bulkDeleteOpen} onOpenChange={setBulkDeleteOpen} title={`Delete ${selectedIds.length} selected payment${selectedIds.length === 1 ? '' : 's'}?`} description="Split-group children will be deleted together with their source payment." onConfirm={() => { void deleteSelectedPayments() }} />
        {selectedDuplicate && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"><div className="w-full max-w-md space-y-3 rounded-xl bg-card p-4"><h2 className="font-semibold">Resolve possible duplicate</h2><p className="text-sm text-muted-foreground">{paymentCategoryLabel(selectedDuplicate.subCategory)} · <MoneyText value={selectedDuplicate.amount} kind={selectedDuplicate.direction === 'credit' ? 'received' : 'paid'} /> · {formatDate(selectedDuplicate.date)}</p>{(selectedDuplicate.reconciliationCandidateIds ?? []).map((id) => { const candidate = allTransactions.find((row) => row.id === id); if (!candidate) return null; return <Button key={id} disabled={duplicateBusy} className="w-full" variant="outline" onClick={() => void resolveDuplicate(() => candidate.status === 'confirmed' ? markFinanceDuplicateResolved(selectedDuplicate.id, id, 'duplicate') : resolveAmbiguousFinanceDuplicate(selectedDuplicate.id, id), candidate.status === 'confirmed' ? 'Confirmed as a duplicate.' : 'Provisional payment merged.')}>{candidate.status === 'confirmed' ? 'Confirm duplicate of' : 'Match provisional payment'} {candidate.payeeName ?? candidate.workerId ?? candidate.id} · {money(candidate.amount)}</Button> })}{selectedDuplicate.originatedInApp && <Button disabled={duplicateBusy} className="w-full" variant="outline" onClick={() => void resolveDuplicate(() => markFinanceDuplicateResolved(selectedDuplicate.id, selectedDuplicate.originatedInApp!, 'duplicate'), 'Confirmed as a duplicate.')}>Confirm as duplicate of {allTransactions.find((row) => row.id === selectedDuplicate.originatedInApp)?.payeeName ?? 'in-app payment'}</Button>}<Button disabled={duplicateBusy} className="w-full" variant="secondary" onClick={() => void resolveDuplicate(() => markFinanceDuplicateResolved(selectedDuplicate.id, selectedDuplicate.originatedInApp ?? '', 'separate'), 'Marked as separate; it is now in the review queue.')}>Mark as separate payment</Button><Button className="w-full" variant="ghost" onClick={() => setSelectedDuplicate(null)}>Close</Button></div></div>}
      </div>
    </>
  )
}
