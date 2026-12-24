import * as React from 'react'
import { httpsCallable } from 'firebase/functions'
import { PageHeader } from '@/components/PageHeader'
import { Button } from '@/components/ui/button'
import { functions } from '@/lib/firebase'
import { useAccount } from '@/components/AuthGate'
import { formatDate } from '@/lib/dates'
import { MoneyText } from '@/components/MoneyText'
import { paymentCategoryLabel } from '@/lib/constants'
import { toast } from '@/lib/toast'
import { weeklySummary } from '@/lib/compute/weekly'
import type { AccountRole, Attendance, SyncedTransaction, Worker } from '@/lib/types'

type PortalRecord = Record<string, unknown> & { kind: string; id?: string }
type PortalResponse = { accountId: string; role: AccountRole; sections: Record<string, boolean>; records: PortalRecord[] }

export function Portal() {
  const { accountId, member } = useAccount()
  const [data, setData] = React.useState<PortalResponse>()
  const [busy, setBusy] = React.useState(true)
  const [date, setDate] = React.useState(new Date().toISOString().slice(0, 10))
  const [buildingId, setBuildingId] = React.useState('')
  const [workerId, setWorkerId] = React.useState('')
  const [blocks, setBlocks] = React.useState<number[]>([])
  const [submitting, setSubmitting] = React.useState(false)

  const load = React.useCallback(async () => {
    if (!functions) return
    setBusy(true)
    try {
      const getPortal = httpsCallable<{ accountId: string }, PortalResponse>(functions, 'getPortalData')
      const result = await getPortal({ accountId })
      setData(result.data)
    } catch (error) {
      toast.error((error as Error).message)
    } finally { setBusy(false) }
  }, [accountId])

  React.useEffect(() => { void load() }, [load])

  const submitAttendance = async () => {
    if (!functions || !buildingId || blocks.length === 0 || (member.role === 'staff' && !workerId)) return
    setSubmitting(true)
    try {
      const submit = httpsCallable(functions, 'submitAttendance')
      await submit({ accountId, buildingId, date, blocks, ...(member.role === 'staff' ? { workerId } : {}) })
      toast.success('Attendance submitted for admin review.')
      setBlocks([])
    } catch (error) {
      toast.error((error as Error).message)
    } finally { setSubmitting(false) }
  }

  if (busy) return <div className="p-6 text-center">Loading portal…</div>
  const role = data?.role ?? member.role
  const records = data?.records ?? []
  const ownAttendance = records.filter((row) => row.kind === 'attendance')
  const payments = records.filter((row) => row.kind === 'payment')
  const buildings = records.filter((row) => row.kind === 'building')
  const buildingOptions = records.filter((row) => row.kind === 'submissionBuildingOption')
  const floors = records.filter((row) => row.kind === 'mold')
  const workerOptions = records.filter((row) => row.kind === 'workerOption')
  const canSubmit = (role === 'worker' && data?.sections.submitAttendance) || (role === 'staff' && data?.sections.submitAttendanceForSite)
  const balanceInputs = records.find((row) => row.kind === 'workerBalanceInputs')
  const workerBalance = balanceInputs?.worker as Worker | undefined
  const balanceSettings = records.find((row) => row.kind === 'balanceSettings')
  const balanceWeekStartsOn = Number(balanceSettings?.weekStartsOn ?? 1) as 0 | 1 | 2 | 3 | 4 | 5 | 6
  const balanceAttendance = records.filter((row) => row.kind === 'attendance').map((row) => ({
    id: String(row.id), workerId: String(workerBalance?.id ?? member.linkedEntityId ?? ''),
    buildingId: '', date: String(row.date), blocks: row.blocks as number[], dayFraction: Number(row.dayFraction),
  } as Attendance))
  const balancePayments = payments.map((row) => ({
    id: String(row.id), workerId: String(workerBalance?.id ?? member.linkedEntityId ?? ''),
    date: String(row.date), amount: Number(row.amount), direction: row.direction as 'credit' | 'debit',
    subCategory: String(row.subCategory), assignmentStatus: 'assigned', lastSeenAmount: Number(row.amount), firstSeenAt: 0, updatedAt: 0,
  } as SyncedTransaction))
  const balance = workerBalance && data?.sections.ownWeeklyBalance
    ? weeklySummary([workerBalance], balanceAttendance, balancePayments, date, balanceWeekStartsOn).rows[0]
    : undefined

  return <main className="mx-auto min-h-dvh max-w-3xl space-y-4 p-4">
    <PageHeader title={`${role[0].toUpperCase()}${role.slice(1)} portal`} />
    {role === 'worker' && data?.sections.ownAttendance && <section className="rounded-xl border border-border bg-card p-4"><h2 className="font-semibold">My attendance</h2><div className="mt-3 space-y-2">{ownAttendance.map((row, index) => <p key={String(row.id ?? index)} className="text-sm">{String(row.date)} · {String(row.dayFraction)} day · blocks {Array.isArray(row.blocks) ? row.blocks.join(', ') : ''}</p>)}</div></section>}
    {role === 'worker' && data?.sections.ownWageFoodPayments && <section className="rounded-xl border border-border bg-card p-4"><h2 className="font-semibold">Payments</h2><div className="mt-3 space-y-2">{payments.map((row) => <p key={String(row.id)} className="text-sm">{String(row.date)} · {paymentCategoryLabel(String(row.subCategory))} · <MoneyText value={-(Number(row.amount) || 0)} signed kind="paid" /></p>)}</div></section>}
    {role === 'worker' && data?.sections.ownWeeklyBalance && balance && <section className="space-y-3 rounded-xl border border-border bg-card p-4"><h2 className="font-semibold">Weekly balance</h2><label className="block text-sm">Week containing<input className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2" type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label><div className="grid grid-cols-2 gap-3 text-sm"><p>Previous balance <MoneyText value={balance.previousBalance} signed kind="balance" className="block" /></p><p>Attendance &amp; food <MoneyText value={balance.total} kind="paid" className="block" /></p><p>Payments <MoneyText value={balance.paid} kind="paid" className="block" /></p><p>Week balance <MoneyText value={balance.current} signed kind="balance" className="block" /></p><p className="col-span-2">Final balance <MoneyText value={balance.finalBalance} signed kind="balance" className="block" /></p></div></section>}
    {role === 'owner' && <><section className="rounded-xl border border-border bg-card p-4"><h2 className="font-semibold">My buildings</h2>{data?.sections.theirBuildings && buildings.map((row) => <p className="mt-2 text-sm" key={String(row.id)}>{String(row.location ?? 'Building')} · {String(row.status)}</p>)}</section>{data?.sections.floorProgress && <section className="rounded-xl border border-border bg-card p-4"><h2 className="font-semibold">Floor progress</h2>{floors.map((row) => <p key={String(row.id)} className="mt-2 text-sm">{String(row.floorName)} · {String(row.workStatus)}</p>)}</section>}</>}
    {role === 'staff' && data?.sections.assignedBuildings && <section className="rounded-xl border border-border bg-card p-4"><h2 className="font-semibold">Assigned buildings</h2>{buildings.map((row) => <p key={String(row.id)} className="mt-2 text-sm">{String(row.location)} · {String(row.status)}</p>)}</section>}
    {canSubmit && <section className="space-y-3 rounded-xl border border-border bg-card p-4"><h2 className="font-semibold">Submit attendance for admin review</h2>{role === 'staff' && <label className="block text-sm">Worker<select value={workerId} onChange={(event) => setWorkerId(event.target.value)} className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2"><option value="">Select worker</option>{workerOptions.map((row) => <option key={String(row.id)} value={String(row.id)}>{String(row.name)}</option>)}</select></label>}<label className="block text-sm">Building<select value={buildingId} onChange={(event) => setBuildingId(event.target.value)} className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2"><option value="">Select building</option>{(role === 'staff' ? buildingOptions : buildingOptions).map((row) => <option key={String(row.id)} value={String(row.id)}>{String(row.location || row.id)}</option>)}</select></label><label className="block text-sm">Date<input className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2" type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label><fieldset className="flex gap-4"><legend className="text-sm">Shift blocks</legend>{[1, 2, 3].map((block) => <label key={block} className="flex items-center gap-1 text-sm"><input type="checkbox" checked={blocks.includes(block)} onChange={(event) => setBlocks((current) => event.target.checked ? [...current, block].sort() : current.filter((value) => value !== block))} />{block}</label>)}</fieldset><Button disabled={submitting || !buildingId || !blocks.length || (role === 'staff' && !workerId)} onClick={() => void submitAttendance()}>{submitting ? 'Submitting…' : 'Submit for approval'}</Button></section>}
    {data?.sections.receiptsOutstanding && records.some((row) => row.kind === 'receivable') && <section className="rounded-xl border border-border bg-card p-4"><h2 className="font-semibold">Receipts outstanding</h2>{records.filter((row) => row.kind === 'receivable').map((row) => <p key={String(row.id)} className="mt-2 text-sm">{String(row.floorName)} · outstanding <MoneyText value={Number(row.outstanding) || 0} kind="outstanding" /></p>)}</section>}
    <p className="text-xs text-muted-foreground">Date formatting: {formatDate(date)}. Portal data is limited to the enabled sections for your assigned role.</p>
  </main>
}
