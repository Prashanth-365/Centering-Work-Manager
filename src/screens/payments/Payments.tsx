import * as React from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { where } from 'firebase/firestore'
import { CheckCircle2, Inbox, Plus, RefreshCw, Undo2, WandSparkles } from 'lucide-react'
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
  useAssignedTransactionsPage,
  useTransactionAliases,
  useWorkers,
} from '@/lib/hooks'
import { autoAssignFinanceTransactions, unassignTransaction, updateSettlementStatus, markFinanceDuplicateResolved, resolveAmbiguousFinanceDuplicate } from '@/lib/repo'
import { reconcilePendingFinanceTransactions } from '@/lib/sync'
import { canAutoAssign, suggestFinanceAssignment } from '@/lib/financeMatching'
import { toast } from '@/lib/toast'
import { byId, buildingName } from '@/lib/select'
import { formatDate } from '@/lib/dates'
import { money } from '@/lib/format'
import { confirmedTransactions } from '@/lib/settlement'
import type { OtherExpenseType, SubCategory, SyncedTransaction } from '@/lib/types'
import { cn } from '@/lib/utils'
import { PaymentTransactionDialog } from '@/components/PaymentTransactionDialog'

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
              {txn.subCategory}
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
            isCredit ? 'text-green-600 dark:text-green-400' : 'text-foreground',
          )}
        >
          {money(txn.amount)}
        </span>
      </div>
    </button>
  )
}

interface CatDef {
  key: string
  label: string
  match: (t: SyncedTransaction) => boolean
}

const BASE_CATS: { key: SubCategory; label: string }[] = [
  { key: 'OwnerReceipt', label: 'Owner Receipts' },
  { key: 'Wage', label: 'Wage' },
  { key: 'Advance', label: 'Advance' },
  { key: 'Food', label: 'Food' },
  { key: 'Transport', label: 'Transport' },
  { key: 'Rent', label: 'Rent' },
  { key: 'Material', label: 'Material' },
]

/** Filter categories: the 7 base sub-categories + one per OtherExpense type
 * (Finance Cost, Theft, …) + a catch-all "Other" for uncategorised OtherExpense.
 * Keys (e.g. `other:FinanceCost`) double as the deep-link `cat` param. */
function buildCategoryDefs(otherTypes: OtherExpenseType[]): CatDef[] {
  const known = new Set(otherTypes.map((t) => t.name))
  const base: CatDef[] = BASE_CATS.map((b) => ({
    key: b.key,
    label: b.label,
    match: (t) => t.subCategory === b.key,
  }))
  const others: CatDef[] = otherTypes.map((ot) => ({
    key: `other:${ot.name}`,
    label: ot.name,
    match: (t) => t.subCategory === 'OtherExpense' && t.otherExpenseType === ot.name,
  }))
  const rest: CatDef = {
    key: 'other:__rest__',
    label: 'Other',
    match: (t) => t.subCategory === 'OtherExpense' && !known.has(t.otherExpenseType ?? ''),
  }
  return [...base, ...others, rest]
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
  const [pageSize, setPageSize] = React.useState(30)
  const pageFilters = React.useMemo(() => [
    ...(from ? [where('date', '>=', from)] : []),
    ...(to ? [where('date', '<=', to)] : []),
  ], [from, to])
  const assignedPage = useAssignedTransactionsPage(pageSize, pageFilters, `${from}|${to}`)
  const { rows: assignedRows, hasMore: hasMoreAssigned, loading: assignedLoading, loadMore: loadMoreAssigned, refresh: refreshAssigned } = assignedPage
  const assigned = React.useMemo(() => confirmedTransactions(assignedRows), [assignedRows])

  const buildingsById = React.useMemo(() => byId(buildings), [buildings])
  const ownersById = React.useMemo(() => byId(owners), [owners])
  const workersById = React.useMemo(() => byId(workers), [workers])
  const moldsById = React.useMemo(() => byId(molds), [molds])

  // Deep-link state (Dashboard overhead → assigned tab, filtered by category + period).
  const [tab, setTab] = React.useState(() => (params.get('tab') === 'assigned' || params.get('tab') === 'completed' ? 'completed' : 'review'))
  const [popupIdx, setPopupIdx] = React.useState<number | null>(null)
  const [detailAssigned, setDetailAssigned] = React.useState<SyncedTransaction | null>(null)
  const [selectedDuplicate, setSelectedDuplicate] = React.useState<SyncedTransaction | null>(null)
  const [duplicateBusy, setDuplicateBusy] = React.useState(false)
  const [selected, setSelected] = React.useState<Set<string>>(
    () => new Set((params.get('cat') ?? '').split(',').filter(Boolean)),
  )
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
    const cat = params.get('cat')
    if (cat != null) setSelected(new Set(cat.split(',').filter(Boolean)))
    if (params.get('from') != null) setFrom(params.get('from') ?? '')
    if (params.get('to') != null) setTo(params.get('to') ?? '')
  }, [params])

  const catDefs = React.useMemo(() => buildCategoryDefs(otherTypes), [otherTypes])
  const matchByKey = React.useMemo(() => new Map(catDefs.map((d) => [d.key, d.match])), [catDefs])

  // Date-range filtered, then category filtered (empty selection = all categories).
  const dateFiltered = React.useMemo(
    () => assigned.filter((t) => (!from || t.date >= from) && (!to || t.date <= to)),
    [assigned, from, to],
  )
  const filteredAssigned = React.useMemo(() => {
    if (selected.size === 0) return dateFiltered
    return dateFiltered.filter((t) => [...selected].some((k) => matchByKey.get(k)?.(t)))
  }, [dateFiltered, selected, matchByKey])

  const countByKey = React.useMemo(() => {
    const m = new Map<string, number>()
    for (const d of catDefs) m.set(d.key, dateFiltered.filter(d.match).length)
    return m
  }, [catDefs, dateFiltered])

  function toggleCat(key: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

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
                {pendingPayments.length > 0 && <section className="space-y-2"><h3 className="text-sm font-semibold">Awaiting confirmation ({pendingPayments.length})</h3>{pendingPayments.map((txn) => <div key={txn.id} className="flex items-center justify-between gap-2 rounded-lg border p-3"><div><p className="text-sm font-medium">{txn.subCategory} · {txn.payeeName ?? txn.workerId ?? 'Payment'}</p><p className="text-xs text-muted-foreground">{formatDate(txn.date)} · {money(txn.amount)} · awaiting confirmation</p></div><Button size="sm" onClick={() => void updateSettlementStatus(txn.id, 'confirmed').then(() => { refreshAssigned(); toast.success('Payment confirmed.') }).catch((error) => toast.error(error instanceof Error ? error.message : 'Could not confirm payment.'))}>Confirm</Button></div>)}</section>}
                {duplicatePayments.length > 0 && <section className="space-y-2"><h3 className="text-sm font-semibold">Duplicates / ambiguous imports ({duplicatePayments.length})</h3>{duplicatePayments.map((txn) => <button key={txn.id} type="button" className="w-full rounded-lg border p-3 text-left" onClick={() => setSelectedDuplicate(txn)}><p className="text-sm font-medium">{txn.subCategory} · {money(txn.amount)}</p><p className="text-xs text-muted-foreground">{formatDate(txn.date)} · {txn.reconciliationCandidateIds?.length ? 'Choose the matching payment' : 'Possible duplicate — resolve manually'}</p></button>)}</section>}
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
            {assigned.length === 0 && !hasMoreAssigned && !assignedLoading ? (
              <EmptyState icon={Inbox} title="No assigned payments yet" />
            ) : (
              <>
                {/* Date range */}
                <div className="flex items-end gap-2">
                  <label className="flex-1 text-xs text-muted-foreground">
                    From
                    <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="mt-1 h-10 text-sm" />
                  </label>
                  <label className="flex-1 text-xs text-muted-foreground">
                    To
                    <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="mt-1 h-10 text-sm" />
                  </label>
                  {(from || to) && (
                    <Button variant="outline" className="h-10" onClick={() => { setFrom(''); setTo('') }}>
                      Clear
                    </Button>
                  )}
                </div>
                <div className="flex items-center justify-between gap-3"><p className="text-xs text-muted-foreground">Showing {assigned.length}{hasMoreAssigned ? '+' : ''} completed transactions in this date range.</p><label className="flex items-center gap-2 text-xs text-muted-foreground">Page size<Select value={String(pageSize)} onValueChange={(value) => setPageSize(Number(value))}><SelectTrigger className="h-9 w-20"><SelectValue /></SelectTrigger><SelectContent>{[10, 30, 50, 100].map((size) => <SelectItem key={size} value={String(size)}>{size}</SelectItem>)}</SelectContent></Select></label></div>
                {assigned.length === 0 && assignedLoading && <p className="py-4 text-center text-sm text-muted-foreground">Loading assigned transactions…</p>}

                {/* Category multi-select */}
                <div className="no-scrollbar -mx-4 flex gap-1.5 overflow-x-auto px-4">
                  <button
                    onClick={() => setSelected(new Set())}
                    className={cn(
                      'shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition',
                      selected.size === 0
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-border text-foreground/70 hover:text-foreground',
                    )}
                  >
                    All
                  </button>
                  {catDefs.map((d) => {
                    const on = selected.has(d.key)
                    const n = countByKey.get(d.key) ?? 0
                    return (
                      <button
                        key={d.key}
                        onClick={() => toggleCat(d.key)}
                        className={cn(
                          'shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition',
                          on
                            ? 'border-primary bg-primary/10 text-primary'
                            : 'border-border text-foreground/70 hover:text-foreground',
                        )}
                      >
                        {d.label}
                        {n > 0 && <span className="ml-1 opacity-70">{n}</span>}
                      </button>
                    )
                  })}
                </div>

                {/* Result count + total */}
                <div className="flex items-center justify-between px-1 text-xs text-muted-foreground">
                  <span>{filteredAssigned.length} of {assigned.length}</span>
                  <span className="tabular font-medium text-foreground">{money(total)}</span>
                </div>

                {filteredAssigned.length === 0 && !hasMoreAssigned ? (
                  <EmptyState icon={Inbox} title="No matches" description="Try adjusting the date range or categories." />
                ) : filteredAssigned.length > 0 ? (
                  <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                    {filteredAssigned.map((t) => (
                      <div key={t.id} className="flex items-center gap-2 px-3.5 py-2.5">
                        <div className="min-w-0 flex-1">
                          <button type="button" className="flex flex-wrap items-center gap-1.5 text-left" onClick={() => setDetailAssigned(t)}>
                            <Badge variant={t.direction === 'credit' ? 'success' : 'muted'}>{t.subCategory}</Badge>
                            {t.settlementMode && <Badge variant="outline">{t.settlementMode}</Badge>}
                            {t.status === 'duplicate' && <Badge variant="warning">duplicate</Badge>}
                            {t.source && t.source !== 'financeImport' && t.status !== 'duplicate' && <Badge variant={t.status === 'provisional' ? 'warning' : 'secondary'}>{t.status ?? 'confirmed'}</Badge>}
                            <span className="truncate text-sm font-medium">{targetLabel(t)}</span>
                          </button>
                          <p className="text-xs text-muted-foreground">{formatDate(t.date)}{t.description ? ` · ${t.description}` : ''}</p>
                        </div>
                        <span className="tabular text-sm font-semibold">{money(t.amount)}</span>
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
                {hasMoreAssigned && <Button variant="outline" className="w-full" disabled={assignedLoading} onClick={() => void loadMoreAssigned().catch((error) => toast.error(error instanceof Error ? error.message : 'Could not load assigned transactions.'))}>{assignedLoading ? 'Loading…' : 'Load more'}</Button>}
              </>
            )}
          </TabsContent>
        </Tabs>
        <PaymentTransactionDialog transaction={detailAssigned} location={detailAssigned ? targetLabel(detailAssigned) : ''} onClose={() => setDetailAssigned(null)} />
        {selectedDuplicate && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"><div className="w-full max-w-md space-y-3 rounded-xl bg-card p-4"><h2 className="font-semibold">Resolve possible duplicate</h2><p className="text-sm text-muted-foreground">{selectedDuplicate.subCategory} · {money(selectedDuplicate.amount)} · {formatDate(selectedDuplicate.date)}</p>{(selectedDuplicate.reconciliationCandidateIds ?? []).map((id) => { const candidate = allTransactions.find((row) => row.id === id); if (!candidate) return null; return <Button key={id} disabled={duplicateBusy} className="w-full" variant="outline" onClick={() => void resolveDuplicate(() => candidate.status === 'confirmed' ? markFinanceDuplicateResolved(selectedDuplicate.id, id, 'duplicate') : resolveAmbiguousFinanceDuplicate(selectedDuplicate.id, id), candidate.status === 'confirmed' ? 'Confirmed as a duplicate.' : 'Provisional payment merged.')}>{candidate.status === 'confirmed' ? 'Confirm duplicate of' : 'Match provisional payment'} {candidate.payeeName ?? candidate.workerId ?? candidate.id} · {money(candidate.amount)}</Button> })}{selectedDuplicate.originatedInApp && <Button disabled={duplicateBusy} className="w-full" variant="outline" onClick={() => void resolveDuplicate(() => markFinanceDuplicateResolved(selectedDuplicate.id, selectedDuplicate.originatedInApp!, 'duplicate'), 'Confirmed as a duplicate.')}>Confirm as duplicate of {allTransactions.find((row) => row.id === selectedDuplicate.originatedInApp)?.payeeName ?? 'in-app payment'}</Button>}<Button disabled={duplicateBusy} className="w-full" variant="secondary" onClick={() => void resolveDuplicate(() => markFinanceDuplicateResolved(selectedDuplicate.id, selectedDuplicate.originatedInApp ?? '', 'separate'), 'Marked as separate; it is now in the review queue.')}>Mark as separate payment</Button><Button className="w-full" variant="ghost" onClick={() => setSelectedDuplicate(null)}>Close</Button></div></div>}
      </div>
    </>
  )
}
