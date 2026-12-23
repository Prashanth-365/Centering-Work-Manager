import * as React from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { CheckCircle2, Filter, Inbox, Pencil, Plus, RefreshCw, Trash2, Undo2, WandSparkles } from 'lucide-react'
import { PageHeader } from '@/components/PageHeader'
import { EmptyState } from '@/components/EmptyState'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { AssignPopup } from './AssignPopup'
import {
  useAllMolds,
  useBuildings,
  useOtherExpenseTypes,
  useOwners,
  useReviewQueue,
  useAllTransactions,
  usePendingPayments,
  useDuplicatePayments,
  useTransactions,
  useTransactionAliases,
  useWorkers,
} from '@/lib/hooks'
import { autoAssignFinanceTransactions, deleteFinanceTransaction, unassignTransaction, updateCompletedTransaction, updateSettlementStatus, markFinanceDuplicateResolved, resolveAmbiguousFinanceDuplicate } from '@/lib/repo'
import { reconcilePendingFinanceTransactions } from '@/lib/sync'
import { canAutoAssign, suggestFinanceAssignment } from '@/lib/financeMatching'
import { toast } from '@/lib/toast'
import { byId, buildingName } from '@/lib/select'
import { formatDate } from '@/lib/dates'
import { money, moneyTone } from '@/lib/format'
import { assignedSettledTransactions } from '@/lib/settlement'
import type { OtherExpenseType, SubCategory, SyncedTransaction } from '@/lib/types'
import { cn } from '@/lib/utils'
import { PaymentTransactionDialog } from '@/components/PaymentTransactionDialog'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { MoneyText } from '@/components/MoneyText'
import { paymentCategoryLabel } from '@/lib/constants'

/** Compact row in the review queue list. */
function ReviewRow({
  txn,
  buildingsById,
  ownersById,
  workersById,
  moldsById,
  onClick,
}: {
  txn: SyncedTransaction
  buildingsById: Map<string, import('@/lib/types').Building>
  ownersById: Map<string, import('@/lib/types').Owner>
  workersById: Map<string, import('@/lib/types').Worker>
  moldsById: Map<string, import('@/lib/types').Mold>
  onClick: () => void
}) {
  const isCredit = txn.direction === 'credit'
  const needsReview = txn.assignmentStatus === 'needsReview'

  let target = '—'
  if (txn.buildingId) {
    const b = buildingName(buildingsById.get(txn.buildingId), ownersById)
    const m = txn.moldId ? moldsById.get(txn.moldId)?.floorName : undefined
    target = m ? `${b} · ${m}` : b
  } else if (txn.workerId) {
    target = workersById.get(txn.workerId)?.name ?? 'Worker'
  }

  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full rounded-xl border border-border bg-card p-3.5 text-left shadow-card transition hover:border-primary/50 hover:shadow-md active:scale-[0.99]"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1">
            <Badge variant={isCredit ? 'success' : 'secondary'} className="text-xs">
              {paymentCategoryLabel(txn.subCategory)}
            </Badge>
            {needsReview && (
              <Badge variant="warning" className="text-xs">
                <RefreshCw className="size-3" />
                changed
              </Badge>
            )}
          </div>
          <p className="mt-1 truncate text-xs text-muted-foreground">
            {formatDate(txn.date)}
            {txn.description ? ` · ${txn.description}` : ''}
          </p>
          {(txn.tags ?? []).length > 0 && (
            <p className="mt-0.5 truncate text-[10px] text-muted-foreground">
              {txn.tags!.join(' · ')}
            </p>
          )}
          {target !== '—' && (
            <p className="mt-0.5 truncate text-xs font-medium text-foreground/80">{target}</p>
          )}
        </div>
        <span
          className={cn(
            'shrink-0 font-bold tabular-nums',
            moneyTone(txn.amount),
          )}
        >
          {money(txn.amount)}
        </span>
      </div>
    </button>
  )
}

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
  const [pageSize, setPageSize] = React.useState(30)
  const transactions = useTransactions()
  const assigned = React.useMemo(() => assignedSettledTransactions(transactions), [transactions])
  const [shownCount, setShownCount] = React.useState(30)
  const assignedLoading = false
  const refreshAssigned = React.useCallback(() => undefined, [])

  const buildingsById = React.useMemo(() => byId(buildings), [buildings])
  const ownersById = React.useMemo(() => byId(owners), [owners])
  const workersById = React.useMemo(() => byId(workers), [workers])
  const moldsById = React.useMemo(() => byId(molds), [molds])

  // Deep-link state (Dashboard overhead → assigned tab, filtered by category + period).
  const [tab, setTab] = React.useState(() => (params.get('tab') === 'assigned' || params.get('tab') === 'completed' ? 'completed' : 'review'))
  const [popupIdx, setPopupIdx] = React.useState<number | null>(null)
  const [detailAssigned, setDetailAssigned] = React.useState<SyncedTransaction | null>(null)
  const [editingAssigned, setEditingAssigned] = React.useState<SyncedTransaction | null>(null)
  const [deletingAssigned, setDeletingAssigned] = React.useState<SyncedTransaction | null>(null)
  const [editDate, setEditDate] = React.useState('')
  const [editAmount, setEditAmount] = React.useState('')
  const [editDescription, setEditDescription] = React.useState('')
  const [editBusy, setEditBusy] = React.useState(false)
  const [selectedDuplicate, setSelectedDuplicate] = React.useState<SyncedTransaction | null>(null)
  const [duplicateBusy, setDuplicateBusy] = React.useState(false)
  const reviewCount = queue.length + pendingPayments.length + duplicatePayments.length
  const sortedQueue = React.useMemo(
    () => [...queue].sort((a, b) => {
      if (a.assignmentStatus !== b.assignmentStatus) return a.assignmentStatus === 'needsReview' ? -1 : 1
      return a.date < b.date ? 1 : -1
    }),
    [queue],
  )

  const safeAssignments = React.useMemo(() => sortedQueue.flatMap((txn) => {
    const suggestion = suggestFinanceAssignment(txn, { buildings, owners, workers, molds, aliases })
    return canAutoAssign(txn, suggestion) ? [{ id: txn.id, patch: { buildingId: suggestion.buildingId, moldId: suggestion.moldId, workerId: suggestion.workerId } }] : []
  }), [sortedQueue, buildings, owners, workers, molds, aliases])

  async function autoAssignSafeMatches() {
    if (!safeAssignments.length || autoAssigning) return
    setAutoAssigning(true)
    try {
      const count = await autoAssignFinanceTransactions(safeAssignments)
      toast.success(`${count} transaction${count === 1 ? '' : 's'} auto-assigned.`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Auto-assign failed.')
    } finally {
      setAutoAssigning(false)
    }
  }

  function openAssignedEdit(transaction: SyncedTransaction) {
    setEditingAssigned(transaction)
    setEditDate(transaction.date)
    setEditAmount(String(transaction.amount))
    setEditDescription(transaction.description ?? '')
  }

  async function saveAssignedEdit() {
    if (!editingAssigned) return
    setEditBusy(true)
    try {
      await updateCompletedTransaction(editingAssigned.id, { date: editDate, amount: Number(editAmount), description: editDescription })
      setEditingAssigned(null)
      toast.success('Payment updated.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not update payment.')
    } finally {
      setEditBusy(false)
    }
  }

  async function deleteAssignedPayment() {
    if (!deletingAssigned) return
    try {
      await deleteFinanceTransaction(deletingAssigned.id)
      setDeletingAssigned(null)
      toast.success('Payment deleted.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not delete payment.')
      setDeletingAssigned(null)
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
  const filteredAssigned = React.useMemo(() => assigned.filter((t) => {
    if (category && t.subCategory !== category) return false
    if (subcategory) {
      const ownerId = t.buildingId ? buildingsById.get(t.buildingId)?.ownerId : undefined
      if ((ownerId ?? t.workerId ?? t.otherExpenseType ?? t.materialDescription ?? '') !== subcategory) return false
    }
    if (from && t.date < from || to && t.date > to) return false
    if (mode && t.settlementMode !== mode) return false
    if (filterBuildingId && t.buildingId !== filterBuildingId) return false
    if (filterMoldId && t.moldId !== filterMoldId) return false
    if (filterWorkerId && t.workerId !== filterWorkerId) return false
    if (filterType && (t.otherExpenseType ?? t.materialDescription ?? '') !== filterType) return false
    return true
  }), [assigned, category, subcategory, from, to, mode, filterBuildingId, filterMoldId, filterWorkerId, filterType, buildingsById])

  const subcategoryOptions = React.useMemo(() => {
    const categoryRows = assigned.filter((t) => !category || t.subCategory === category)
    if (category === 'OwnerReceipt') return [...new Map(categoryRows.flatMap((t) => { const ownerId = t.buildingId ? buildingsById.get(t.buildingId)?.ownerId : undefined; const owner = ownerId ? ownersById.get(ownerId) : undefined; return owner ? [[owner.id, { value: owner.id, label: owner.name }] as const] : [] })).values()]
    if (['Wage', 'Advance', 'Food', 'Transport', 'Rent'].includes(category)) return [...new Map(categoryRows.filter((t) => t.workerId).map((t) => [t.workerId!, { value: t.workerId!, label: workersById.get(t.workerId!)?.name ?? 'Worker' }])).values()]
    if (category === 'Material') return [...new Set(categoryRows.map((t) => t.materialDescription).filter((value): value is string => !!value))].map((value) => ({ value, label: value }))
    if (category === 'OtherExpense') return [...new Set(categoryRows.map((t) => t.otherExpenseType).filter((value): value is string => !!value))].map((value) => ({ value, label: value }))
    return []
  }, [assigned, category, buildingsById, ownersById, workersById])

  const selectedOwnerBuildings = React.useMemo(() => buildings.filter((building) => {
    const ownerReceipt = assigned.find((txn) => txn.subCategory === 'OwnerReceipt' && txn.buildingId === building.id)
    return selectedCategory !== 'OwnerReceipt' || (!!ownerReceipt && (!subcategory || building.ownerId === subcategory))
  }), [buildings, assigned, selectedCategory, subcategory])
  const availableMolds = React.useMemo(() => molds.filter((mold) => !filterBuildingId || mold.buildingId === filterBuildingId), [molds, filterBuildingId])
  const availableWorkers = React.useMemo(() => workers.filter((worker) => !selectedCategory || !['Wage', 'Advance', 'Food', 'Transport', 'Rent'].includes(selectedCategory) || assigned.some((txn) => txn.subCategory === selectedCategory && txn.workerId === worker.id)), [workers, assigned, selectedCategory])

  function targetLabel(t: SyncedTransaction): string {
    if (t.buildingId) {
      const b = buildingName(buildingsById.get(t.buildingId), ownersById)
      const m = t.moldId ? moldsById.get(t.moldId)?.floorName : undefined
      return m ? `${b} · ${m}` : b
    }
    if (t.workerId) return workersById.get(t.workerId)?.name ?? 'Worker'
    if (t.materialDescription) return t.materialDescription
    if (t.otherExpenseType) return t.otherExpenseType
    return '—'
  }

  const total = filteredAssigned.reduce((s, t) => s + t.amount, 0)
  const [reconciling, setReconciling] = React.useState(false)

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
                {pendingPayments.length > 0 && <section className="space-y-2"><h3 className="text-sm font-semibold">Awaiting confirmation ({pendingPayments.length})</h3>{pendingPayments.map((txn) => <div key={txn.id} className="flex items-center justify-between gap-2 rounded-lg border p-3"><div><p className="text-sm font-medium">{paymentCategoryLabel(txn.subCategory)} · {txn.payeeName ?? txn.workerId ?? 'Payment'}</p><p className="text-xs text-muted-foreground">{formatDate(txn.date)} · <MoneyText value={txn.amount} /> · awaiting confirmation</p></div><Button size="sm" onClick={() => void updateSettlementStatus(txn.id, 'confirmed').then(() => { refreshAssigned(); toast.success('Payment confirmed.') }).catch((error) => toast.error(error instanceof Error ? error.message : 'Could not confirm payment.'))}>Confirm</Button></div>)}</section>}
                {duplicatePayments.length > 0 && <section className="space-y-2"><h3 className="text-sm font-semibold">Duplicates / ambiguous imports ({duplicatePayments.length})</h3>{duplicatePayments.map((txn) => <button key={txn.id} type="button" className="w-full rounded-lg border p-3 text-left" onClick={() => setSelectedDuplicate(txn)}><p className="text-sm font-medium">{paymentCategoryLabel(txn.subCategory)} · <MoneyText value={txn.amount} /></p><p className="text-xs text-muted-foreground">{formatDate(txn.date)} · {txn.reconciliationCandidateIds?.length ? 'Choose the matching payment' : 'Possible duplicate — resolve manually'}</p></button>)}</section>}
                {sortedQueue.length > 0 && <section className="space-y-2"><h3 className="text-sm font-semibold">Imported transactions to assign ({sortedQueue.length})</h3>{sortedQueue.map((t, i) => (
                  <ReviewRow
                    key={t.id}
                    txn={t}
                    buildingsById={buildingsById}
                    ownersById={ownersById}
                    workersById={workersById}
                    moldsById={moldsById}
                    onClick={() => setPopupIdx(i)}
                  />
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
                {assigned.length === 0 && !assignedLoading ? (
              <EmptyState icon={Inbox} title="No assigned payments yet" />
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
                      {['Wage', 'Advance', 'Food', 'Transport', 'Rent'].includes(category) && <label className="block text-xs text-muted-foreground">Worker<Select value={filterWorkerId || 'all'} onValueChange={(value) => setFilterWorkerId(value === 'all' ? '' : value)}><SelectTrigger className="mt-1"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All workers</SelectItem>{availableWorkers.map((worker) => <SelectItem key={worker.id} value={worker.id}>{worker.name}</SelectItem>)}</SelectContent></Select></label>}
                      {['Material', 'Transport', 'OtherExpense'].includes(category) && <label className="block text-xs text-muted-foreground">Type<Input value={filterType} onChange={(event) => setFilterType(event.target.value)} placeholder="All types" className="mt-1" /></label>}
                      <div className="grid grid-cols-2 gap-3"><label className="text-xs text-muted-foreground">From<Input type="date" value={from} onChange={(event) => setFrom(event.target.value)} className="mt-1" /></label><label className="text-xs text-muted-foreground">To<Input type="date" value={to} onChange={(event) => setTo(event.target.value)} className="mt-1" /></label></div>
                      <label className="block text-xs text-muted-foreground">Mode<Select value={mode || 'all'} onValueChange={(value) => setMode(value === 'all' ? '' : value)}><SelectTrigger className="mt-1"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All modes</SelectItem><SelectItem value="cash">Cash</SelectItem><SelectItem value="online">Online</SelectItem></SelectContent></Select></label>
                      <div className="flex gap-2"><Button type="button" variant="outline" className="flex-1" onClick={() => { setFrom(''); setTo(''); setMode(''); setFilterBuildingId(''); setFilterMoldId(''); setFilterWorkerId(''); setFilterType('') }}>Clear filters</Button><Button type="button" className="flex-1" onClick={() => setFiltersOpen(false)}>Done</Button></div>
                    </div>
                  </DialogContent>
                </Dialog>
                <div className="flex items-center justify-between gap-3"><p className="text-xs text-muted-foreground">Showing {Math.min(shownCount, filteredAssigned.length)} of {filteredAssigned.length} matching payments.</p><label className="flex items-center gap-2 text-xs text-muted-foreground">Page size<Select value={String(pageSize)} onValueChange={(value) => { const size = Number(value); setPageSize(size); setShownCount(size) }}><SelectTrigger className="h-9 w-20"><SelectValue /></SelectTrigger><SelectContent>{[10, 30, 50, 100].map((size) => <SelectItem key={size} value={String(size)}>{size}</SelectItem>)}</SelectContent></Select></label></div>
                {assigned.length === 0 && assignedLoading && <p className="py-4 text-center text-sm text-muted-foreground">Loading assigned transactions…</p>}

                {/* Result count + total */}
                <div className="flex items-center justify-between px-1 text-xs text-muted-foreground">
                  <span>{filteredAssigned.length} of {assigned.length}</span>
                  <span className={cn('tabular font-medium', moneyTone(total))}>{money(total)}</span>
                </div>

                {filteredAssigned.length === 0 ? (
                  <EmptyState icon={Inbox} title="No matches" description="Try adjusting the date range or categories." />
                ) : filteredAssigned.slice(0, shownCount).length > 0 ? (
                  <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                    {filteredAssigned.slice(0, shownCount).map((t) => (
                      <div key={t.id} className="flex items-center gap-2 px-3.5 py-2.5">
                        <div className="min-w-0 flex-1">
                          <button type="button" className="flex flex-wrap items-center gap-1.5 text-left" onClick={() => setDetailAssigned(t)}>
                            <Badge variant={t.direction === 'credit' ? 'success' : 'muted'}>{paymentCategoryLabel(t.subCategory)}</Badge>
                            {t.settlementMode && <Badge variant="outline">{t.settlementMode}</Badge>}
                            {t.status === 'duplicate' && <Badge variant="warning">duplicate</Badge>}
                            {t.source && t.source !== 'financeImport' && t.status !== 'duplicate' && <Badge variant={t.status === 'provisional' ? 'warning' : 'secondary'}>{t.status ?? 'confirmed'}</Badge>}
                            <span className="truncate text-sm font-medium">{targetLabel(t)}</span>
                          </button>
                          <p className="text-xs text-muted-foreground">{formatDate(t.date)}{t.description ? ` · ${t.description}` : ''}</p>
                        </div>
                        <span className={cn('tabular text-sm font-semibold', moneyTone(t.amount))}>{money(t.amount)}</span>
                        <button
                          type="button"
                          onClick={() => openAssignedEdit(t)}
                          className="flex size-8 items-center justify-center rounded-full text-muted-foreground transition hover:bg-accent"
                          aria-label="Edit payment"
                        >
                          <Pencil className="size-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeletingAssigned(t)}
                          className="flex size-8 items-center justify-center rounded-full text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive"
                          aria-label="Delete payment"
                        >
                          <Trash2 className="size-4" />
                        </button>
                        <button
                          onClick={() => void unassignTransaction(t.id).then(refreshAssigned).catch((error) => toast.error(error instanceof Error ? error.message : 'Could not unassign transaction.'))}
                          className="flex size-8 items-center justify-center rounded-full text-muted-foreground transition hover:bg-accent"
                          aria-label="Unassign"
                        >
                          <Undo2 className="size-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
                {filteredAssigned.length > shownCount && <Button variant="outline" className="w-full" onClick={() => setShownCount((count) => count + pageSize)}>Show more</Button>}
              </>
            )}
          </TabsContent>
        </Tabs>
        <PaymentTransactionDialog transaction={detailAssigned} location={detailAssigned ? targetLabel(detailAssigned) : ''} onClose={() => setDetailAssigned(null)} />
        <Dialog open={!!editingAssigned} onOpenChange={(open) => { if (!open && !editBusy) setEditingAssigned(null) }}>
          <DialogContent>
            <DialogHeader><DialogTitle>Edit payment</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">{editingAssigned ? paymentCategoryLabel(editingAssigned.subCategory) : ''} · {editingAssigned ? targetLabel(editingAssigned) : ''}</p>
              <label className="block text-sm">Date<Input type="date" value={editDate} onChange={(event) => setEditDate(event.target.value)} className="mt-1" /></label>
              <label className="block text-sm">Amount<Input type="number" min="0.01" step="0.01" value={editAmount} onChange={(event) => setEditAmount(event.target.value)} className="mt-1" /></label>
              <label className="block text-sm">Description<Input value={editDescription} onChange={(event) => setEditDescription(event.target.value)} className="mt-1" /></label>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={editBusy} onClick={() => setEditingAssigned(null)}>Cancel</Button>
              <Button type="button" disabled={editBusy || !editDate || !editAmount || Number(editAmount) <= 0} onClick={() => void saveAssignedEdit()}>{editBusy ? 'Saving…' : 'Save changes'}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <ConfirmDialog
          open={!!deletingAssigned}
          onOpenChange={(open) => { if (!open) setDeletingAssigned(null) }}
          title="Delete this payment?"
          description="The payment will be removed from financial totals and the building receivable will be recalculated."
          onConfirm={() => { void deleteAssignedPayment() }}
        />
        {selectedDuplicate && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"><div className="w-full max-w-md space-y-3 rounded-xl bg-card p-4"><h2 className="font-semibold">Resolve possible duplicate</h2><p className="text-sm text-muted-foreground">{paymentCategoryLabel(selectedDuplicate.subCategory)} · {money(selectedDuplicate.amount)} · {formatDate(selectedDuplicate.date)}</p>{(selectedDuplicate.reconciliationCandidateIds ?? []).map((id) => { const candidate = allTransactions.find((row) => row.id === id); if (!candidate) return null; return <Button key={id} disabled={duplicateBusy} className="w-full" variant="outline" onClick={() => void resolveDuplicate(() => candidate.status === 'confirmed' ? markFinanceDuplicateResolved(selectedDuplicate.id, id, 'duplicate') : resolveAmbiguousFinanceDuplicate(selectedDuplicate.id, id), candidate.status === 'confirmed' ? 'Confirmed as a duplicate.' : 'Provisional payment merged.')}>{candidate.status === 'confirmed' ? 'Confirm duplicate of' : 'Match provisional payment'} {candidate.payeeName ?? candidate.workerId ?? candidate.id} · {money(candidate.amount)}</Button> })}{selectedDuplicate.originatedInApp && <Button disabled={duplicateBusy} className="w-full" variant="outline" onClick={() => void resolveDuplicate(() => markFinanceDuplicateResolved(selectedDuplicate.id, selectedDuplicate.originatedInApp!, 'duplicate'), 'Confirmed as a duplicate.')}>Confirm as duplicate of {allTransactions.find((row) => row.id === selectedDuplicate.originatedInApp)?.payeeName ?? 'in-app payment'}</Button>}<Button disabled={duplicateBusy} className="w-full" variant="secondary" onClick={() => void resolveDuplicate(() => markFinanceDuplicateResolved(selectedDuplicate.id, selectedDuplicate.originatedInApp ?? '', 'separate'), 'Marked as separate; it is now in the review queue.')}>Mark as separate payment</Button><Button className="w-full" variant="ghost" onClick={() => setSelectedDuplicate(null)}>Close</Button></div></div>}
      </div>
    </>
  )
}
