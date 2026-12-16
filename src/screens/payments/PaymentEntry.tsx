import * as React from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { FormScaffold } from '@/components/FormScaffold'
import { Field } from '@/components/Field'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useAllMolds, useBuildings, useOtherExpenseTypes, useOwners, useWorkers, useProvisionalTotalForWorker, useAttendanceForWorker, useSettings, useTransactionsForWorker } from '@/lib/hooks'
import { createFinancePayment } from '@/lib/repo'
import { SUBCATEGORY_FIELDS } from '@/lib/constants'
import { rankRecentBuildings } from '@/lib/financeMatching'
import { buildUpiPayUrl } from '@/lib/settlement'
import { buildingName, byId } from '@/lib/select'
import { todayISO } from '@/lib/dates'
import { money } from '@/lib/format'
import { isAndroid, isNative, launchUpiPayment, scanPayeeVpa } from '@/lib/native'
import { workerBalance } from '@/lib/compute/balance'
import type { WeekStart } from '@/lib/dates'
import { QrCode } from 'lucide-react'
import type { SettlementSource, SettlementStatus, SubCategory, SyncedTransaction } from '@/lib/types'
import { toast } from '@/lib/toast'

export function PaymentEntry() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const workers = useWorkers(true)
  const owners = useOwners()
  const buildings = useBuildings()
  const molds = useAllMolds()
  const otherTypes = useOtherExpenseTypes()
  const ownersById = React.useMemo(() => byId(owners), [owners])
  const [category, setCategory] = React.useState<SubCategory>((params.get('category') as SubCategory) || 'Wage')
  const [workerId, setWorkerId] = React.useState(params.get('workerId') || '')
  const [buildingId, setBuildingId] = React.useState('')
  const [moldId, setMoldId] = React.useState('')
  const [material, setMaterial] = React.useState('')
  const [otherType, setOtherType] = React.useState('')
  const [mode, setMode] = React.useState<'cash' | 'online'>(params.get('upi') === '1' && params.get('category') !== 'OwnerReceipt' ? 'online' : 'cash')
  const [amount, setAmount] = React.useState(params.get('amount') || '')
  const [date, setDate] = React.useState(todayISO())
  const [note, setNote] = React.useState('')
  const [vpa, setVpa] = React.useState(params.get('vpa') || '')
  const [payeeName, setPayeeName] = React.useState(params.get('payeeName') || '')
  const [saving, setSaving] = React.useState(false)
  const worker = workers.find((item) => item.id === workerId)
  const attendance = useAttendanceForWorker(workerId)
  const confirmedWorkerTransactions = useTransactionsForWorker(workerId)
  const settings = useSettings()
  const provisionalTotal = useProvisionalTotalForWorker(workerId)
  const currentBalance = worker ? workerBalance(worker, attendance, confirmedWorkerTransactions, (settings.weekStartsOn ?? 1) as WeekStart).balance : undefined
  const fields = SUBCATEGORY_FIELDS[category] ?? []
  const onlineSource: SettlementSource = params.get('upi') === '1' && isAndroid() && vpa ? 'upiInApp' : 'manualOnline'

  async function save(status: SettlementStatus, source = mode === 'cash' ? 'manualCash' : onlineSource) {
    const value = Number(amount)
    if (!Number.isFinite(value) || value <= 0) throw new Error('Enter an amount greater than zero.')
    const entityId = fields.includes('worker') ? workerId : undefined
    const txn: Omit<SyncedTransaction, 'id' | 'createdAt' | 'updatedAt' | 'firstSeenAt' | 'lastSeenAmount'> = {
      source,
      settlementMode: mode,
      status,
      date,
      dateTime: Date.now(),
      amount: value,
      direction: category === 'OwnerReceipt' ? 'credit' : 'debit',
      txnType: category === 'OwnerReceipt' ? 'credit' : 'debit',
      subCategory: category,
      typeName: category,
      description: note.trim() || undefined,
      assignmentStatus: 'assigned',
      workerId: fields.includes('worker') ? workerId : undefined,
      buildingId: fields.includes('building') ? buildingId : undefined,
      moldId: fields.includes('mold') ? moldId || undefined : undefined,
      materialDescription: fields.includes('materialDescription') ? material.trim() : undefined,
      otherExpenseType: fields.includes('otherExpenseType') ? otherType : undefined,
      settlementEntityId: entityId || undefined,
      payeeVpa: mode === 'online' ? vpa.trim() || undefined : undefined,
      payeeName: mode === 'online' ? payeeName.trim() || worker?.name : undefined,
    }
    await createFinancePayment(txn)
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (category === 'OwnerReceipt' && mode !== 'cash') { toast.error('Owner receipts can only be recorded as cash.'); return }
    if (fields.includes('worker') && !workerId || fields.includes('building') && (!buildingId || !moldId) || fields.includes('materialDescription') && !material.trim() || fields.includes('otherExpenseType') && !otherType) {
      toast.error('Complete the payment assignment fields.'); return
    }
    setSaving(true)
    try {
      const entityId = fields.includes('worker') ? workerId : ''
      if (mode === 'cash') {
        await save('confirmed', 'manualCash')
        toast.success('Cash payment recorded.')
        navigate('/payments', { replace: true })
      } else if (params.get('upi') === '1' && isAndroid() && vpa) {
        const url = buildUpiPayUrl({ vpa, name: payeeName || worker?.name || '', amount: Number(amount), note })
        const result = await launchUpiPayment(url)
        const returnedResponse = [result.status, result.response].filter(Boolean).join(' ')
        const suggested = /success|submitted/i.test(returnedResponse) ? 'success' : /fail|cancel/i.test(returnedResponse) ? 'failed' : 'pending'
        navigate(`/payments/confirm?${new URLSearchParams({ category, workerId, buildingId, moldId, material, otherType, amount, date, note, vpa, payeeName, entityId, source: 'upiInApp', upi: '1', suggestion: suggested }).toString()}`)
      } else {
        if (params.get('upi') === '1' && !isAndroid()) toast.info('UPI auto-launch is Android-only. Continue to log this as a manual online payment.')
        navigate(`/payments/confirm?${new URLSearchParams({ category, workerId, buildingId, moldId, material, otherType, amount, date, note, vpa, payeeName, entityId, source: onlineSource, suggestion: 'pending' }).toString()}`)
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save payment.')
    } finally { setSaving(false) }
  }

  return <FormScaffold title="Record payment" subtitle="Admin payment entry" onSubmit={submit} submitting={saving} submitLabel={mode === 'cash' ? 'Save confirmed cash' : params.get('upi') === '1' ? 'Continue to UPI' : 'Continue'}>
    <div className="space-y-3">
      <Field label="Category"><Select value={category} onValueChange={(value) => { const next = value as SubCategory; setCategory(next); if (next === 'OwnerReceipt') setMode('cash'); setWorkerId(''); setBuildingId(''); setMoldId('') }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{(['OwnerReceipt','Wage','Advance','Food','Transport','Rent','Material','OtherExpense'] as SubCategory[]).map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent></Select></Field>
      {fields.includes('worker') && <Field label="Worker"><Combobox value={workerId} onChange={(value) => { const id = value ?? ''; setWorkerId(id); const found = workers.find((item) => item.id === id); setVpa(found?.vpa ?? ''); setPayeeName(found?.payeeName ?? found?.name ?? '') }} options={workers.map((item) => ({ value: item.id, label: item.name, sublabel: item.type }))} placeholder="Select worker" /></Field>}
      {fields.includes('building') && <><Field label="Building"><Combobox value={buildingId} onChange={(value) => { setBuildingId(value ?? ''); setMoldId('') }} options={rankRecentBuildings(buildings, molds).map((b) => ({ value: b.id, label: buildingName(b, ownersById), sublabel: b.location }))} placeholder="Select building" /></Field><Field label="Floor"><Combobox value={moldId} onChange={(value) => setMoldId(value ?? '')} options={molds.filter((m) => m.buildingId === buildingId).map((m) => ({ value: m.id, label: m.floorName }))} placeholder="Select floor" disabled={!buildingId} /></Field></>}
      {fields.includes('materialDescription') && <Field label="Material / payee"><Input value={material} onChange={(e) => setMaterial(e.target.value)} required /></Field>}
      {fields.includes('otherExpenseType') && <Field label="Expense type"><Combobox value={otherType} onChange={(value) => setOtherType(value ?? '')} options={otherTypes.map((item) => ({ value: item.name, label: item.name }))} placeholder="Select type" /></Field>}
      <Field label="Settlement"><Select value={category === 'OwnerReceipt' ? 'cash' : mode} onValueChange={(value) => setMode(value as 'cash'|'online')}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="cash">Cash — confirmed immediately</SelectItem><SelectItem value="online" disabled={category === 'OwnerReceipt'}>Online — status required</SelectItem></SelectContent></Select></Field>
      {params.get('upi') === '1' && workerId && !worker?.vpa && <p className="text-xs text-amber-700">No VPA is saved for this worker. Enter one below or select another worker.</p>}
      {mode === 'online' && <><Field label="Payee VPA (optional)"><Input value={vpa} onChange={(e) => setVpa(e.target.value)} /></Field><Field label="Payee name"><Input value={payeeName} onChange={(e) => setPayeeName(e.target.value)} /></Field>{!isNative() && params.get('upi') === '1' && <p className="text-xs text-muted-foreground">UPI auto-launch is Android-only; this will be logged as a manual online payment.</p>}</>}
      <div className="grid grid-cols-2 gap-3"><Field label="Amount"><Input type="number" min="0.01" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required /></Field><Field label="Date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></Field></div>
      <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      {params.get('upi') === '1' && isNative() && <Button type="button" variant="outline" className="w-full" onClick={async () => { try { setVpa(await scanPayeeVpa()); toast.success('VPA read from QR. Verify before paying.') } catch (error) { toast.error(error instanceof Error ? error.message : 'QR scan failed.') } }}><QrCode className="size-4"/>Scan payee QR</Button>}
      {worker && <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs"><p>Confirmed balance: {money(currentBalance ?? 0)}</p><p>Provisional payments not deducted: {money(provisionalTotal)}</p>{provisionalTotal > 0 && <p className="mt-1 font-medium">Check pending payments before sending another payment.</p>}</div>}
      {params.get('upi') === '1' && <p className="text-xs text-muted-foreground">On Android, the UPI app chooser launches before you declare the outcome. Returned status is only a suggestion; your choice controls whether it counts.</p>}
    </div>
  </FormScaffold>
}
