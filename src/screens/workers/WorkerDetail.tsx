import * as React from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ClipboardList, Pencil, Phone, Send, UtensilsCrossed, Wallet } from 'lucide-react'
import { PageHeader } from '@/components/PageHeader'
import { Thumb } from '@/components/Thumb'
import { Stat } from '@/components/Stat'
import { MoneyText } from '@/components/MoneyText'
import { paymentCategoryLabel } from '@/lib/constants'
import { EmptyState } from '@/components/EmptyState'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DeleteButton } from '@/components/DeleteButton'
import { deleteWorker } from '@/lib/repo'
import {
  useAllMolds,
  useAttendanceForWorker,
  useBuildings,
  useOwners,
  useSettings,
  useTransactionsForWorker,
  usePendingPayments,
  useWorker,
} from '@/lib/hooks'
import { workerBalance } from '@/lib/compute/balance'
import { currentWage, wageOnDate } from '@/lib/compute/wage'
import { dailyFoodBreakdown, type FoodEntry } from '@/lib/compute/food'
import { BALANCE_SUBCATS } from '@/lib/constants'
import { byId, buildingName } from '@/lib/select'
import { formatDate } from '@/lib/dates'
import { days, money } from '@/lib/format'
import type { WeekStart } from '@/lib/dates'

const FOOD_LABEL: Record<string, string> = {
  meal: 'Per meal',
  fixedPerDay: 'Fixed / day',
  fixedPerWeek: 'Fixed / week',
}

export function WorkerDetail() {
  const { id } = useParams()
  const worker = useWorker(id)
  const attendance = useAttendanceForWorker(id)
  const txns = useTransactionsForWorker(id)
  const pendingPayments = usePendingPayments(id).filter((txn) => ['Wage', 'Advance', 'Food'].includes(txn.subCategory))
  const buildings = useBuildings()
  const owners = useOwners()
  const molds = useAllMolds()
  const settings = useSettings()
  const buildingsById = React.useMemo(() => byId(buildings), [buildings])
  const ownersById = React.useMemo(() => byId(owners), [owners])
  const moldsById = React.useMemo(() => byId(molds), [molds])

  const navigate = useNavigate()
  if (!worker) return <PageHeader title="Worker" back />
  const ws = (settings.weekStartsOn ?? 1) as WeekStart
  const bal = workerBalance(worker, attendance, txns, ws)
  const payTxns = [...txns].sort((a, b) => (a.date < b.date ? 1 : -1))

  // Computed daily food per day (display-only — never a transaction, no
  // double-count). Shown as a single line at the end of each day's lines.
  const foodByDate = new Map<string, number>()
  for (const f of dailyFoodBreakdown(worker, attendance as FoodEntry[])) {
    foodByDate.set(f.date, f.foodAmount)
  }
  // Attendance rows interleaved with a food line whenever the date changes.
  const sortedAttendance = [...attendance].sort((a, b) => (a.date < b.date ? 1 : -1))

  return (
    <>
      <PageHeader
        title={worker.name}
        subtitle={worker.type}
        back
        actions={
          <>
            <Button asChild size="sm"><Link to={`/payments/new?${new URLSearchParams({ upi: '1', category: 'Wage', workerId: worker.id, vpa: worker.vpa ?? '', payeeName: worker.payeeName || worker.name, amount: String(Math.max(0, bal.balance)) }).toString()}`}><Send className="size-4"/>Pay</Link></Button>
            <Button asChild variant="ghost" size="icon">
              <Link to={`/workers/${worker.id}/edit`} aria-label="Edit">
                <Pencil className="size-5" />
              </Link>
            </Button>
            <DeleteButton
              onDelete={async () => { await deleteWorker(worker.id); navigate('/workers', { replace: true }) }}
              label="Delete worker"
            />
          </>
        }
      />
      <div className="space-y-4 p-4">
        <div className="flex items-center gap-3 rounded-xl border border-border bg-card p-4 shadow-card">
          <Thumb blob={worker.photoThumb} name={worker.name} className="size-14 text-lg" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="muted">{worker.type}</Badge>
              {!worker.active && <Badge variant="outline">Inactive</Badge>}
            </div>
        {pendingPayments.length > 0 && <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3"><p className="text-sm font-semibold">Awaiting confirmation (<MoneyText value={pendingPayments.reduce((sum, txn) => sum + txn.amount, 0)} kind="paid" />)</p><p className="text-xs text-muted-foreground">These payments are not yet deducted from the confirmed balance. Check before making another payment.</p>{pendingPayments.map((txn) => <p key={txn.id} className="mt-1 text-xs"><MoneyText value={-txn.amount} signed kind="paid" /> paid · {formatDate(txn.date)} · awaiting confirmation</p>)}</div>}
            <p className="mt-1 text-sm text-muted-foreground">
              {money(currentWage(worker))}/day · Food: {FOOD_LABEL[worker.foodMode]}
            </p>
          </div>
          {worker.phone && (
            <Button asChild variant="outline" size="icon">
              <a href={`tel:${worker.phone}`} aria-label="Call">
                <Phone className="size-5" />
              </a>
            </Button>
          )}
        </div>

        <div className="grid grid-cols-3 gap-2.5">
          <Stat label="Owed" amount={bal.owed} kind="paid" sub="Wage + food" />
          <Stat label="Paid" amount={bal.paid} kind="paid" />
          <Stat
            label="Balance"
            value={<MoneyText value={bal.balance} balance kind="balance" />}
            sub={bal.balance > 0.5 ? 'you owe' : bal.balance < -0.5 ? 'advance' : 'settled'}
          />
        </div>

        <Tabs defaultValue="attendance">
          <TabsList className="w-full">
            <TabsTrigger value="attendance">
              <ClipboardList className="size-4" />
              Attendance
            </TabsTrigger>
            <TabsTrigger value="payments">
              <Wallet className="size-4" />
              Payments
            </TabsTrigger>
          </TabsList>

          <TabsContent value="attendance">
            {attendance.length === 0 ? (
              <EmptyState icon={ClipboardList} title="No attendance" />
            ) : (
              <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                {sortedAttendance.map((a, i) => {
                  const b = buildingsById.get(a.buildingId)
                  const m = a.moldId ? moldsById.get(a.moldId) : undefined
                  // Last line for this date? (rows are sorted newest-first, grouped by date)
                  const isDayEnd = sortedAttendance[i + 1]?.date !== a.date
                  const food = foodByDate.get(a.date) ?? 0
                  return (
                    <React.Fragment key={a.id}>
                      <Link
                        to={`/attendance/${a.id}/edit`}
                        className="flex items-center justify-between gap-2 px-3.5 py-2.5 transition active:bg-accent"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">
                            {buildingName(b, ownersById)}
                            {m ? ` · ${m.floorName}` : ''}
                          </p>
                          <p className="text-xs text-muted-foreground">{formatDate(a.date)}</p>
                        </div>
                        <div className="text-right">
                          <p className="tabular text-sm font-semibold">{days(a.dayFraction)} day</p>
                          <p className="tabular text-xs text-muted-foreground">
                          <MoneyText value={a.dayFraction * wageOnDate(worker, a.date)} kind="paid" />
                          </p>
                        </div>
                      </Link>
                      {isDayEnd && food > 0 && (
                        <div className="flex items-center justify-between gap-2 bg-muted/40 px-3.5 py-1.5">
                          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                            <UtensilsCrossed className="size-3.5" />
                            Food — {formatDate(a.date)}
                          </span>
                          <MoneyText value={food} kind="paid" className="text-xs font-medium" />
                        </div>
                      )}
                    </React.Fragment>
                  )
                })}
              </div>
            )}
          </TabsContent>

          <TabsContent value="payments">
            {payTxns.length === 0 ? (
              <EmptyState icon={Wallet} title="No payments assigned" />
            ) : (
              <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                {payTxns.map((t) => {
                  const affectsBalance = BALANCE_SUBCATS.has(t.subCategory)
                  return (
                    <div key={t.id} className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5"><p className="truncate text-sm font-medium">{paymentCategoryLabel(t.subCategory)}</p>{t.settlementMode && <Badge variant="outline">{t.settlementMode}</Badge>}{t.status === 'provisional' && <Badge variant="warning">pending</Badge>}</div>
                        <p className="text-xs text-muted-foreground">{formatDate(t.date)}{!affectsBalance && ' · provision'}{t.payeeName ? ` · ${t.payeeName}` : ''}</p>
                      </div>
                      <MoneyText value={-t.amount} signed kind="paid" className="text-sm" />
                    </div>
                  )
                })}
              </div>
            )}
          </TabsContent>
        </Tabs>
      </div>
    </>
  )
}
