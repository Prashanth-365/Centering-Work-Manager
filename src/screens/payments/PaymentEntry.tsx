import * as React from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { FormScaffold } from '@/components/FormScaffold'
import { Field } from '@/components/Field'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useAllMolds, useBuildings, useOtherExpenseTypes, useOwners, useWorkers, useProvisionalTotalForWorker, useAttendanceForWorker, useSettings, useTransactionsForWorker, useAllTransactions } from '@/lib/hooks'
import { allocateOwnerPaymentSplits, createFinancePayment, createInAppPayment, updateOwnerPaymentSplitSource } from '@/lib/repo'
import { SUBCATEGORY_FIELDS, paymentCategoryLabel } from '@/lib/constants'
import { rankRecentBuildings } from '@/lib/financeMatching'
import { buildingName, byId } from '@/lib/select'
import { todayISO } from '@/lib/dates'
import { money } from '@/lib/format'
import { MoneyText } from '@/components/MoneyText'
import { moldOutstanding } from '@/lib/compute/profit'
import { clampSplitPrefill } from '@/lib/paymentSplit'
import { copyText, isAndroid, isNative, launchUpiAppChooser, onAppStateChange } from '@/lib/native'
import { workerBalance } from '@/lib/compute/balance'
import { buildingReceivable } from '@/lib/compute/profit'
import type { WeekStart } from '@/lib/dates'
import type { SettlementSource, SettlementStatus, SubCategory, SyncedTransaction } from '@/lib/types'
import { toast } from '@/lib/toast'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

export function PaymentEntry() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const returnTo = params.get('returnTo')
  const workers = useWorkers(true)
  const owners = useOwners()
  const buildings = useBuildings()
  const molds = useAllMolds()
  const transactions = useAllTransactions()
  const otherTypes = useOtherExpenseTypes()
  const ownersById = React.useMemo(() => byId(owners), [owners])
  const [category, setCategory] = React.useState<SubCategory>((params.get('category') as SubCategory) || 'Wage')
  const [workerId, setWorkerId] = React.useState(params.get('workerId') || '')
  const [buildingId, setBuildingId] = React.useState('')
  const [moldId, setMoldId] = React.useState('')
  const [ownerSplitMode, setOwnerSplitMode] = React.useState(false)
  const [ownerAllocations, setOwnerAllocations] = React.useState<{ buildingId: string; moldId: string; amount: number }[]>([])
  const [ownerAdvanceExplicit, setOwnerAdvanceExplicit] = React.useState(false)
  const [material, setMaterial] = React.useState('')
  const [otherType, setOtherType] = React.useState('')
  const [mode, setMode] = React.useState<'cash' | 'online'>(params.get('upi') === '1' && params.get('category') !== 'OwnerReceipt' ? 'online' : 'cash')
  const [amount, setAmount] = React.useState(params.get('amount') || '')
  const [date, setDate] = React.useState(todayISO())
  const [note, setNote] = React.useState('')
  const [vpa, setVpa] = React.useState(params.get('vpa') || '')
  const [payeeName, setPayeeName] = React.useState(params.get('payeeName') || '')
  const [manualAppReturned, setManualAppReturned] = React.useState(false)
  const manualAppOpenedRef = React.useRef(false)
  const [saving, setSaving] = React.useState(false)
  const [ownerSplitSourceId, setOwnerSplitSourceId] = React.useState<string>()
  const [cashConfirmationOpen, setCashConfirmationOpen] = React.useState(false)
  const worker = workers.find((item) => item.id === workerId)
  const attendance = useAttendanceForWorker(workerId)
  const confirmedWorkerTransactions = useTransactionsForWorker(workerId)
  const settings = useSettings()
  const provisionalTotal = useProvisionalTotalForWorker(workerId)
  const currentBalance = worker ? workerBalance(worker, attendance, confirmedWorkerTransactions, (settings.weekStartsOn ?? 1) as WeekStart).balance : undefined
  const selectedMold = molds.find((mold) => mold.id === moldId)
  const floorOutstanding = selectedMold ? moldOutstanding(selectedMold, transactions) : undefined
  const buildingOutstanding = buildingId ? buildingReceivable(molds.filter((mold) => mold.buildingId === buildingId), transactions) : undefined
  const paymentAmount = Number(amount) || 0
  const shouldSuggestSplit = category === 'OwnerReceipt' && !ownerSplitMode && !!moldId && paymentAmount > (floorOutstanding ?? Number.POSITIVE_INFINITY)
  const fields = SUBCATEGORY_FIELDS[category] ?? []
  const ownerAllocationTotal = ownerAllocations.reduce((sum, allocation) => sum + allocation.amount, 0)
  const ownerAllocationRemainder = Math.max(0, (Number(amount) || 0) - ownerAllocationTotal)
  const ownerAllocationsValid = (ownerAllocations.length > 0 || ownerAdvanceExplicit) && ownerAllocations.every((allocation) => {
    const mold = molds.find((item) => item.id === allocation.moldId)
    return !!mold && mold.buildingId === allocation.buildingId && allocation.amount > 0 && allocation.amount <= moldOutstanding(mold, transactions)
  }) && ownerAllocationTotal <= (Number(amount) || 0) && new Set(ownerAllocations.map((allocation) => allocation.moldId)).size === ownerAllocations.length
  const onlineSource: SettlementSource = isAndroid() && vpa ? 'upiInApp' : 'manualOnline'
  const canSubmit = (!fields.includes('worker') || !!workerId) && (!fields.includes('building') || (!!buildingId && !!moldId)) && (!fields.includes('materialDescription') || !!material.trim()) && (!fields.includes('otherExpenseType') || !!otherType) && (mode !== 'online' || !!vpa.trim())
  const canSubmitFields = (!fields.includes('worker') || !!workerId) && (!fields.includes('building') || (ownerSplitMode ? ownerAllocationsValid : !!buildingId && !!moldId)) && (!fields.includes('materialDescription') || !!material.trim()) && (!fields.includes('otherExpenseType') || !!otherType)
  const canLaunchUpi = canSubmitFields && Number(amount) > 0 && Number.isFinite(Number(amount))

  React.useEffect(() => {
    setManualAppReturned(false)
    manualAppOpenedRef.current = false
  }, [mode, workerId, vpa])

  React.useEffect(() => onAppStateChange((active) => {
    if (active && manualAppOpenedRef.current) {
      setManualAppReturned(true)
      manualAppOpenedRef.current = false
    }
  }), [])

  function startSplitWithSelectedFloor() {
    if (!buildingId || !moldId) return
    const allocation = { buildingId, moldId, amount: clampSplitPrefill(floorOutstanding ?? 0, paymentAmount) }
    setOwnerAllocations([allocation])
    setOwnerAdvanceExplicit(false)
    setOwnerSplitMode(true)
  }

  async function launchNativeUpiChooser() {
    if (!vpa.trim()) { toast.error('Enter the payee UPI ID first.'); return }
    if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) { toast.error('Enter an amount greater than zero.'); return }
    try {
      await copyText(vpa.trim())
      const result = await launchUpiAppChooser()
      if (result.cancelled) {
        manualAppOpenedRef.current = false
        return
      }
      if (result.launched) {
        manualAppOpenedRef.current = true
        toast.success('UPI ID copied. In the UPI app, paste the ID and enter the payment amount.')
      }
    } catch (error) {
      manualAppOpenedRef.current = false
      toast.error(error instanceof Error ? error.message : 'Could not open a UPI payment app.')
    }
  }

  function continueToPaymentConfirmation() {
    const entityId = fields.includes('worker') ? workerId : ''
    navigate(`/payments/confirm?${new URLSearchParams({ category, workerId, buildingId, moldId, material, otherType, amount, date, note, vpa: vpa.trim(), payeeName, entityId, source: onlineSource, ...(returnTo ? { returnTo } : {}), ...(params.get('upi') === '1' ? { upi: '1' } : {}), suggestion: 'pending' }).toString()}`)
  }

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
      buildingId: fields.includes('building') && !ownerSplitMode ? buildingId : undefined,
      moldId: fields.includes('mold') && !ownerSplitMode ? moldId || undefined : undefined,
      materialDescription: fields.includes('materialDescription') ? material.trim() : undefined,
      otherExpenseType: fields.includes('otherExpenseType') ? otherType : undefined,
      settlementEntityId: entityId || undefined,
      payeeVpa: mode === 'online' ? vpa.trim() || undefined : undefined,
      payeeName: mode === 'online' ? payeeName.trim() || worker?.name : undefined,
    }
    if (ownerSplitMode && category === 'OwnerReceipt') {
      if (!ownerAllocationsValid) throw new Error('Add valid floor allocations or explicitly record the full payment as advance.')
      const sourceId = ownerSplitSourceId ?? await createInAppPayment({ ...txn, assignmentStatus: 'unassigned', splitRole: 'source' })
      setOwnerSplitSourceId(sourceId)
      if (ownerSplitSourceId) await updateOwnerPaymentSplitSource(sourceId, { amount: value, date, description: note })
      await allocateOwnerPaymentSplits(sourceId, ownerAllocations.map((allocation) => {
        const mold = molds.find((item) => item.id === allocation.moldId)
        return { ...allocation, outstanding: mold ? moldOutstanding(mold, transactions) : 0 }
      }), { explicitAdvance: ownerAdvanceExplicit })
    } else await createFinancePayment(txn)
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (category === 'OwnerReceipt' && mode !== 'cash') { toast.error('Owner receipts can only be recorded as cash.'); return }
    if (!canSubmitFields) {
      toast.error('Complete the payment assignment fields.'); return
    }
    setSaving(true)
    try {
      if (mode === 'cash') {
        setCashConfirmationOpen(true)
      } else {
        if (!isAndroid()) {
          if (!vpa.trim()) { toast.error('Enter the payee UPI ID first.'); return }
          await copyText(vpa.trim())
          continueToPaymentConfirmation()
        } else {
          if (!canLaunchUpi) { toast.error('Enter a valid amount and payment details first.'); return }
          await launchNativeUpiChooser()
        }
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save payment.')
    } finally { setSaving(false) }
  }

  async function confirmCashPayment() {
    setSaving(true)
    try {
      await save('confirmed', 'manualCash')
      toast.success('Cash payment recorded.')
      navigate('/payments', { replace: true })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save payment.')
      setCashConfirmationOpen(false)
    } finally { setSaving(false) }
  }

  return <FormScaffold title="Record payment" subtitle="Admin payment entry" onSubmit={submit} submitting={saving} submitLabel={mode === 'cash' ? 'Review cash payment' : isAndroid() ? 'Choose UPI app' : 'Continue to payment confirmation'}>
    <div className="space-y-3">
      <Field label="Category"><Select value={category} onValueChange={(value) => { const next = value as SubCategory; setCategory(next); if (next === 'OwnerReceipt') setMode('cash'); setWorkerId(''); setBuildingId(''); setMoldId(''); setOwnerSplitMode(false); setOwnerAllocations([]); setOwnerAdvanceExplicit(false); setOwnerSplitSourceId(undefined) }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{(['OwnerReceipt','Wage','Advance','Food','Transport','Rent','Material','OtherExpense'] as SubCategory[]).map((value) => <SelectItem key={value} value={value}>{paymentCategoryLabel(value)}</SelectItem>)}</SelectContent></Select></Field>
      {fields.includes('worker') && <Field label="Worker"><Combobox value={workerId} onChange={(value) => { const id = value ?? ''; setWorkerId(id); const found = workers.find((item) => item.id === id); setVpa(found?.vpa ?? ''); setPayeeName(found?.payeeName ?? found?.name ?? '') }} options={workers.map((item) => ({ value: item.id, label: item.name, sublabel: item.type }))} placeholder="Select worker" /></Field>}
      {fields.includes('building') && <>
        <div className="flex items-center justify-between rounded-lg border p-3"><div><p className="text-sm font-medium">Split across floors</p><p className="text-xs text-muted-foreground">Assign one payment to multiple floors.</p></div><button type="button" role="switch" aria-checked={ownerSplitMode} onClick={() => setOwnerSplitMode((value) => !value)} className={`relative h-6 w-11 rounded-full transition ${ownerSplitMode ? 'bg-primary' : 'bg-input'}`}><span className={`absolute top-0.5 size-5 rounded-full bg-white transition ${ownerSplitMode ? 'left-5' : 'left-0.5'}`} /></button></div>
        {ownerSplitMode ? <div className="space-y-3 rounded-xl border p-3">{ownerAllocations.map((allocation, index) => {
          const selected = molds.find((mold) => mold.id === allocation.moldId)
          const outstanding = selected ? moldOutstanding(selected, transactions) : 0
          const others = ownerAllocations.reduce((sum, item, otherIndex) => sum + (otherIndex === index ? 0 : item.amount), 0)
          const maxAmount = Math.min(outstanding, Math.max(0, (Number(amount) || 0) - others))
          return <div key={index} className="space-y-2 rounded-lg bg-muted/30 p-2.5"><div className="grid grid-cols-2 gap-2"><Field label="Building"><Combobox options={rankRecentBuildings(buildings, molds).map((building) => ({ value: building.id, label: buildingName(building, ownersById), sublabel: building.location }))} value={allocation.buildingId || undefined} onChange={(value) => setOwnerAllocations((current) => current.map((item, itemIndex) => itemIndex === index ? { buildingId: value ?? '', moldId: '', amount: 0 } : item))} placeholder="Building" /></Field><Field label="Floor"><Combobox options={molds.filter((mold) => mold.buildingId === allocation.buildingId).map((mold) => ({ value: mold.id, label: mold.floorName }))} value={allocation.moldId || undefined} disabled={!allocation.buildingId} onChange={(value) => { const mold = molds.find((item) => item.id === value); const balance = mold ? moldOutstanding(mold, transactions) : 0; setOwnerAllocations((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, moldId: value ?? '', amount: clampSplitPrefill(balance, Math.max(0, (Number(amount) || 0) - others)) } : item)) }} placeholder="Floor" /></Field></div><div className="grid grid-cols-[1fr_auto] items-end gap-2"><Field label="Allocation"><Input type="number" min="0" max={maxAmount} step="0.01" value={allocation.amount || ''} onChange={(event) => setOwnerAllocations((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, amount: Number(event.target.value) || 0 } : item))} /></Field><Button type="button" size="sm" variant="ghost" onClick={() => setOwnerAllocations((current) => current.filter((_, itemIndex) => itemIndex !== index))}>Remove</Button></div><p className="text-[11px] text-muted-foreground">Current outstanding: <MoneyText value={outstanding} kind="outstanding" /></p></div>
        })}<Button type="button" variant="outline" className="w-full" onClick={() => setOwnerAllocations((current) => [...current, { buildingId: '', moldId: '', amount: 0 }])}>Add another floor</Button><div className="flex items-center justify-between rounded-lg bg-muted/40 p-2.5 text-sm"><span>Remaining</span><strong><MoneyText value={ownerAllocationRemainder} kind="received" /></strong></div>{ownerAllocationRemainder > 0 && <label className="flex items-start gap-2 rounded-lg border border-amber-500/30 p-2.5 text-xs"><input type="checkbox" checked={ownerAdvanceExplicit} onChange={(event) => setOwnerAdvanceExplicit(event.target.checked)} className="mt-0.5"/><span>Record <MoneyText value={ownerAllocationRemainder} kind="received" /> as an explicit unassigned advance.</span></label>}</div> : <><Field label="Building"><Combobox value={buildingId} onChange={(value) => { setBuildingId(value ?? ''); setMoldId('') }} options={rankRecentBuildings(buildings, molds).map((building) => ({ value: building.id, label: buildingName(building, ownersById), sublabel: building.location }))} placeholder="Select building" /></Field><Field label="Floor"><Combobox value={moldId} onChange={(value) => setMoldId(value ?? '')} options={molds.filter((mold) => mold.buildingId === buildingId).map((mold) => ({ value: mold.id, label: mold.floorName }))} placeholder="Select floor" disabled={!buildingId} /></Field></>}
      </>}
      {fields.includes('materialDescription') && <Field label="Material / payee"><Input value={material} onChange={(e) => setMaterial(e.target.value)} required /></Field>}
      {fields.includes('otherExpenseType') && <Field label="Expense type"><Combobox value={otherType} onChange={(value) => setOtherType(value ?? '')} options={otherTypes.map((item) => ({ value: item.name, label: item.name }))} placeholder="Select type" /></Field>}
      <Field label="Settlement"><Select value={category === 'OwnerReceipt' ? 'cash' : mode} onValueChange={(value) => setMode(value as 'cash'|'online')}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="cash">Cash</SelectItem><SelectItem value="online" disabled={category === 'OwnerReceipt'}>Online</SelectItem></SelectContent></Select></Field>
      {mode === 'online' && <><Field label="UPI ID"><Input value={vpa} onChange={(e) => setVpa(e.target.value)} autoCapitalize="none" required /></Field><Field label="Payee name"><Input value={payeeName} onChange={(e) => setPayeeName(e.target.value)} /></Field></>}
      <div className="grid grid-cols-2 gap-3"><Field label="Amount"><Input type="number" min="0.01" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required /></Field><Field label="Date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></Field></div>
      <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      {category === 'OwnerReceipt' && buildingId && <div className="rounded-lg border bg-muted/30 p-3 text-xs"><p>Building due: <MoneyText value={buildingOutstanding ?? 0} kind="outstanding" /></p>{selectedMold && <p>Floor due: <MoneyText value={floorOutstanding ?? 0} kind="outstanding" /></p>}{shouldSuggestSplit && <div className="mt-2 flex items-center justify-between gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-2"><span>Amount is above this floor&apos;s due. Consider splitting it across floors.</span><Button type="button" size="sm" variant="outline" onClick={startSplitWithSelectedFloor}>Split payment</Button></div>}</div>}
      {worker && <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs"><p>Confirmed balance: <MoneyText value={currentBalance ?? 0} kind="balance" /></p><p>Provisional payments not deducted: <MoneyText value={provisionalTotal} kind="paid" /></p>{provisionalTotal > 0 && <p className="mt-1 font-medium">Check pending payments before sending another payment.</p>}</div>}
      {mode === 'online' && manualAppReturned && isAndroid() && <Button type="button" variant="outline" className="w-full" onClick={continueToPaymentConfirmation}>Confirm payment outcome (Pending / Success / Failed)</Button>}
    </div>
    <Dialog open={cashConfirmationOpen} onOpenChange={setCashConfirmationOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Confirm cash payment</DialogTitle>
          <DialogDescription>Review the payment before saving it as confirmed.</DialogDescription>
        </DialogHeader>
        <div className="space-y-2 rounded-lg border bg-muted/40 p-3 text-sm">
          <p><span className="text-muted-foreground">Category:</span> {paymentCategoryLabel(category)}</p>
          {worker && <p><span className="text-muted-foreground">Worker:</span> {worker.name}</p>}
          {buildingId && <p><span className="text-muted-foreground">Building:</span> {buildingName(buildings.find((building) => building.id === buildingId), ownersById)}</p>}
          {moldId && <p><span className="text-muted-foreground">Floor:</span> {molds.find((mold) => mold.id === moldId)?.floorName}</p>}
          {ownerSplitMode && ownerAllocations.map((allocation) => <p key={allocation.moldId}><span className="text-muted-foreground">{buildingName(buildings.find((building) => building.id === allocation.buildingId), ownersById)} · {molds.find((mold) => mold.id === allocation.moldId)?.floorName}:</span> <MoneyText value={allocation.amount} kind="received" /></p>)}
          {ownerSplitMode && ownerAllocationRemainder > 0 && <p><span className="text-muted-foreground">Explicit advance:</span> <MoneyText value={ownerAllocationRemainder} kind="received" /></p>}
          {/* no-op: retain confirmation summary context while split flow review is in progress */}
          <p><span className="text-muted-foreground">Amount:</span> <MoneyText value={Number(amount)} kind={category === 'OwnerReceipt' ? 'received' : 'paid'} /></p>
          <p><span className="text-muted-foreground">Date:</span> {date}</p>
          {note.trim() && <p><span className="text-muted-foreground">Note:</span> {note.trim()}</p>}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={() => setCashConfirmationOpen(false)}>Back</Button>
          <Button type="button" disabled={saving} onClick={() => void confirmCashPayment()}>{saving ? 'Saving…' : 'Confirm and save'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </FormScaffold>
}
