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
import { CameraPermissionDeniedError, copyText, getInstalledUpiApps, isAndroid, isNative, launchUpiPayment, onAppStateChange, openCameraSettings, openUpiApp, scanPayeeVpa } from '@/lib/native'
import { workerBalance } from '@/lib/compute/balance'
import type { WeekStart } from '@/lib/dates'
import { QrCode, Send } from 'lucide-react'
import type { SettlementSource, SettlementStatus, SubCategory, SyncedTransaction } from '@/lib/types'
import { toast } from '@/lib/toast'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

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
  const [upiApps, setUpiApps] = React.useState<{ packageName: string; name: string }[]>([])
  const [selectedUpiApp, setSelectedUpiApp] = React.useState('')
  const [cameraDenied, setCameraDenied] = React.useState(false)
  const [manualAppReturned, setManualAppReturned] = React.useState(false)
  const manualAppOpenedRef = React.useRef(false)
  const [saving, setSaving] = React.useState(false)
  const [cashConfirmationOpen, setCashConfirmationOpen] = React.useState(false)
  const worker = workers.find((item) => item.id === workerId)
  const attendance = useAttendanceForWorker(workerId)
  const confirmedWorkerTransactions = useTransactionsForWorker(workerId)
  const settings = useSettings()
  const provisionalTotal = useProvisionalTotalForWorker(workerId)
  const currentBalance = worker ? workerBalance(worker, attendance, confirmedWorkerTransactions, (settings.weekStartsOn ?? 1) as WeekStart).balance : undefined
  const fields = SUBCATEGORY_FIELDS[category] ?? []
  const onlineSource: SettlementSource = params.get('upi') === '1' && isAndroid() && vpa ? 'upiInApp' : 'manualOnline'
  const canSubmit = (!fields.includes('worker') || !!workerId) && (!fields.includes('building') || (!!buildingId && !!moldId)) && (!fields.includes('materialDescription') || !!material.trim()) && (!fields.includes('otherExpenseType') || !!otherType) && (mode !== 'online' || !!vpa.trim())
  const canLaunchUpi = canSubmit && Number(amount) > 0 && Number.isFinite(Number(amount))

  React.useEffect(() => {
    setManualAppReturned(false)
    manualAppOpenedRef.current = false
  }, [mode, workerId, vpa])

  React.useEffect(() => {
    if (!isAndroid()) return
    void getInstalledUpiApps().then((apps) => {
      setUpiApps(apps)
      const saved = localStorage.getItem('preferred-upi-package')
      setSelectedUpiApp(saved && apps.some((app) => app.packageName === saved) ? saved : apps[0]?.packageName ?? '')
    }).catch(() => setUpiApps([]))
  }, [])

  React.useEffect(() => onAppStateChange((active) => {
    if (active && manualAppOpenedRef.current) {
      setManualAppReturned(true)
      manualAppOpenedRef.current = false
    }
  }), [])

  async function openManualUpiApp() {
    if (!vpa.trim()) { toast.error('Enter the worker’s UPI ID first.'); return }
    if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) { toast.error('Enter an amount greater than zero.'); return }
    try {
      await copyText(vpa.trim())
      toast.success('UPI ID copied. Paste it in the UPI app and enter the amount shown here.')
      manualAppOpenedRef.current = true
      if (selectedUpiApp) {
        try { localStorage.setItem('preferred-upi-package', selectedUpiApp) } catch { /* app preference is optional */ }
        await openUpiApp(selectedUpiApp)
      } else {
        setManualAppReturned(true)
        toast.info('Open a UPI app, paste the copied UPI ID, and enter the amount shown here.')
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not copy the UPI ID.')
      return
    }
  }

  function continueToPaymentConfirmation() {
    const entityId = fields.includes('worker') ? workerId : ''
    navigate(`/payments/confirm?${new URLSearchParams({ category, workerId, buildingId, moldId, material, otherType, amount, date, note, vpa: vpa.trim(), payeeName, entityId, source: onlineSource, ...(params.get('upi') === '1' ? { upi: '1' } : {}), suggestion: 'pending' }).toString()}`)
  }

  async function tryOneTapPayment() {
    try {
      const result = await launchUpiPayment(buildUpiPayUrl({ upiId: vpa, name: payeeName || worker?.name || '', amount: Number(amount), note }))
      const response = [result.status, result.response].filter(Boolean).join(' ')
      if (/fail|cancel|error/i.test(response)) {
        toast.info('The UPI app did not complete this request. Continue with the manual copy-and-open option.')
        await openManualUpiApp()
        return
      }
      const suggestion = /success|submitted/i.test(response) ? 'success' : 'pending'
      const entityId = fields.includes('worker') ? workerId : ''
      navigate(`/payments/confirm?${new URLSearchParams({ category, workerId, buildingId, moldId, material, otherType, amount, date, note, vpa, payeeName, entityId, source: 'upiInApp', upi: '1', suggestion }).toString()}`)
    } catch {
      toast.info('No UPI app handled the one-tap request. Continue with the manual copy-and-open option.')
      await openManualUpiApp()
    }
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
      if (mode === 'cash') {
        setCashConfirmationOpen(true)
      } else {
        if (manualAppReturned || !isAndroid()) {
          if (!vpa.trim()) { toast.error('Enter the payee UPI ID first.'); return }
          if (!isAndroid()) await copyText(vpa.trim())
          continueToPaymentConfirmation()
        } else await openManualUpiApp()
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

  return <FormScaffold title="Record payment" subtitle="Admin payment entry" onSubmit={submit} submitting={saving} submitLabel={mode === 'cash' ? 'Review cash payment' : mode === 'online' && !manualAppReturned && isAndroid() ? 'Copy UPI ID and open app' : 'Continue to payment confirmation'}>
    <div className="space-y-3">
      <Field label="Category"><Select value={category} onValueChange={(value) => { const next = value as SubCategory; setCategory(next); if (next === 'OwnerReceipt') setMode('cash'); setWorkerId(''); setBuildingId(''); setMoldId('') }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{(['OwnerReceipt','Wage','Advance','Food','Transport','Rent','Material','OtherExpense'] as SubCategory[]).map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent></Select></Field>
      {fields.includes('worker') && <Field label="Worker"><Combobox value={workerId} onChange={(value) => { const id = value ?? ''; setWorkerId(id); const found = workers.find((item) => item.id === id); setVpa(found?.vpa ?? ''); setPayeeName(found?.payeeName ?? found?.name ?? '') }} options={workers.map((item) => ({ value: item.id, label: item.name, sublabel: item.type }))} placeholder="Select worker" /></Field>}
      {fields.includes('building') && <><Field label="Building"><Combobox value={buildingId} onChange={(value) => { setBuildingId(value ?? ''); setMoldId('') }} options={rankRecentBuildings(buildings, molds).map((b) => ({ value: b.id, label: buildingName(b, ownersById), sublabel: b.location }))} placeholder="Select building" /></Field><Field label="Floor"><Combobox value={moldId} onChange={(value) => setMoldId(value ?? '')} options={molds.filter((m) => m.buildingId === buildingId).map((m) => ({ value: m.id, label: m.floorName }))} placeholder="Select floor" disabled={!buildingId} /></Field></>}
      {fields.includes('materialDescription') && <Field label="Material / payee"><Input value={material} onChange={(e) => setMaterial(e.target.value)} required /></Field>}
      {fields.includes('otherExpenseType') && <Field label="Expense type"><Combobox value={otherType} onChange={(value) => setOtherType(value ?? '')} options={otherTypes.map((item) => ({ value: item.name, label: item.name }))} placeholder="Select type" /></Field>}
      <Field label="Settlement"><Select value={category === 'OwnerReceipt' ? 'cash' : mode} onValueChange={(value) => setMode(value as 'cash'|'online')}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="cash">Cash</SelectItem><SelectItem value="online" disabled={category === 'OwnerReceipt'}>Online</SelectItem></SelectContent></Select></Field>
      {mode === 'online' && <><Field label="UPI ID"><Input value={vpa} onChange={(e) => setVpa(e.target.value)} autoCapitalize="none" required /></Field><Field label="Payee name"><Input value={payeeName} onChange={(e) => setPayeeName(e.target.value)} /></Field></>}
      <div className="grid grid-cols-2 gap-3"><Field label="Amount"><Input type="number" min="0.01" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required /></Field><Field label="Date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></Field></div>
      {mode === 'online' && isAndroid() && upiApps.length > 0 && <Field label="Payment app"><Select value={selectedUpiApp} onValueChange={setSelectedUpiApp}><SelectTrigger><SelectValue placeholder="Choose app" /></SelectTrigger><SelectContent>{upiApps.map((app) => <SelectItem key={app.packageName} value={app.packageName}>{app.name}</SelectItem>)}</SelectContent></Select></Field>}
      <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      {params.get('upi') === '1' && isNative() && <><Button type="button" variant="outline" className="w-full" onClick={async () => { try { setVpa(await scanPayeeVpa()); setCameraDenied(false); toast.success('UPI ID read from QR. Verify before paying.') } catch (error) { if (error instanceof CameraPermissionDeniedError) setCameraDenied(true); else toast.error(error instanceof Error ? error.message : 'QR scan failed.') } }}><QrCode className="size-4"/>Scan UPI QR</Button>{cameraDenied && <div className="space-y-2"><p className="text-sm text-destructive">Camera permission was denied. Enable Camera for this app in system settings, or enter the UPI ID manually.</p><Button type="button" variant="outline" onClick={() => void openCameraSettings().catch(() => toast.error('Could not open app settings.'))}>Open app settings</Button></div>}</>}
      {worker && <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs"><p>Confirmed balance: {money(currentBalance ?? 0)}</p><p>Provisional payments not deducted: {money(provisionalTotal)}</p>{provisionalTotal > 0 && <p className="mt-1 font-medium">Check pending payments before sending another payment.</p>}</div>}
      {mode === 'online' && isAndroid() && params.get('upi') === '1' && vpa && <Button type="button" variant="outline" className="w-full" disabled={!canLaunchUpi} onClick={() => void tryOneTapPayment()}><Send />Try UPI app (best effort)</Button>}
    </div>
    <Dialog open={cashConfirmationOpen} onOpenChange={setCashConfirmationOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Confirm cash payment</DialogTitle>
          <DialogDescription>Review the payment before saving it as confirmed.</DialogDescription>
        </DialogHeader>
        <div className="space-y-2 rounded-lg border bg-muted/40 p-3 text-sm">
          <p><span className="text-muted-foreground">Category:</span> {category}</p>
          {worker && <p><span className="text-muted-foreground">Worker:</span> {worker.name}</p>}
          {buildingId && <p><span className="text-muted-foreground">Building:</span> {buildingName(buildings.find((building) => building.id === buildingId), ownersById)}</p>}
          {moldId && <p><span className="text-muted-foreground">Floor:</span> {molds.find((mold) => mold.id === moldId)?.floorName}</p>}
          <p><span className="text-muted-foreground">Amount:</span> {money(Number(amount))}</p>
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
