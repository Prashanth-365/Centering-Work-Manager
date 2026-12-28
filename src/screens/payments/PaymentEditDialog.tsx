import * as React from 'react'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Field } from '@/components/Field'
import { paymentCategoryLabel } from '@/lib/constants'
import { moldOutstanding } from '@/lib/compute/profit'
import { workerBalance } from '@/lib/compute/balance'
import { useAttendanceForWorker, useSettings, useTransactionsForWorker } from '@/lib/hooks'
import type { Building, Mold, OtherExpenseType, Owner, SyncedTransaction, Worker } from '@/lib/types'
import { byId, buildingName } from '@/lib/select'
import type { WeekStart } from '@/lib/dates'
import { MoneyText } from '@/components/MoneyText'

export interface PaymentEditValues {
  date: string
  amount: number
  description: string
  subCategory: string
  buildingId?: string
  moldId?: string
  workerId?: string
  materialDescription?: string
  otherExpenseType?: string
}

export function PaymentEditDialog({
  transaction,
  buildings,
  owners,
  workers,
  molds,
  transactions,
  otherTypes,
  busy,
  onClose,
  onSave,
}: {
  transaction: SyncedTransaction | null
  buildings: Building[]
  owners: Owner[]
  workers: Worker[]
  molds: Mold[]
  transactions: SyncedTransaction[]
  otherTypes: OtherExpenseType[]
  busy: boolean
  onClose: () => void
  onSave: (values: PaymentEditValues) => void
}) {
  const [date, setDate] = React.useState('')
  const [amount, setAmount] = React.useState('')
  const [description, setDescription] = React.useState('')
  const [subCategory, setSubCategory] = React.useState('')
  const [buildingId, setBuildingId] = React.useState<string>()
  const [moldId, setMoldId] = React.useState<string>()
  const [workerId, setWorkerId] = React.useState<string>()
  const [materialDescription, setMaterialDescription] = React.useState('')
  const [otherExpenseType, setOtherExpenseType] = React.useState<string>()
  const ownersById = React.useMemo(() => byId(owners), [owners])
  const attendance = useAttendanceForWorker(workerId)
  const workerTransactions = useTransactionsForWorker(workerId)
  const settings = useSettings()
  const worker = workers.find((item) => item.id === workerId)
  const balance = worker ? workerBalance(worker, attendance, workerTransactions, (settings.weekStartsOn ?? 1) as WeekStart).balance : undefined
  const floor = molds.find((item) => item.id === moldId)

  React.useEffect(() => {
    setDate(transaction?.date ?? '')
    setAmount(transaction ? String(transaction.amount) : '')
    setDescription(transaction?.description ?? '')
    setSubCategory(transaction ? String(transaction.subCategory) : '')
    setBuildingId(transaction?.buildingId ?? undefined)
    setMoldId(transaction?.moldId ?? undefined)
    setWorkerId(transaction?.workerId ?? undefined)
    setMaterialDescription(transaction?.materialDescription ?? '')
    setOtherExpenseType(transaction?.otherExpenseType ?? undefined)
  }, [transaction])

  const buildingMolds = molds.filter((mold) => mold.buildingId === buildingId)
  const isOwnerReceipt = subCategory === 'OwnerReceipt'
  const needsWorker = ['Wage', 'Advance', 'Food'].includes(subCategory)
  const needsMaterial = subCategory === 'Material'
  const needsOtherType = subCategory === 'OtherExpense'
  const valid = !!date && Number(amount) > 0 && (!isOwnerReceipt || (!!buildingId && !!moldId)) && (!needsWorker || !!workerId) && (!needsMaterial || !!materialDescription.trim()) && (!needsOtherType || !!otherExpenseType)

  function save() {
    if (!valid) return
    onSave({
      date,
      amount: Number(amount),
      description,
      subCategory,
      buildingId: isOwnerReceipt ? buildingId : undefined,
      moldId: isOwnerReceipt ? moldId : undefined,
      workerId: needsWorker ? workerId : undefined,
      materialDescription: needsMaterial ? materialDescription.trim() : undefined,
      otherExpenseType: needsOtherType ? otherExpenseType : undefined,
    })
  }

  return (
    <Dialog open={!!transaction} onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>Edit payment</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <Field label="Category">
            <Combobox options={[
              { value: 'OwnerReceipt', label: paymentCategoryLabel('OwnerReceipt') },
              { value: 'Wage', label: paymentCategoryLabel('Wage') },
              { value: 'Advance', label: paymentCategoryLabel('Advance') },
              { value: 'Food', label: paymentCategoryLabel('Food') },
              { value: 'Transport', label: paymentCategoryLabel('Transport') },
              { value: 'Rent', label: paymentCategoryLabel('Rent') },
              { value: 'Material', label: paymentCategoryLabel('Material') },
              { value: 'OtherExpense', label: paymentCategoryLabel('OtherExpense') },
            ]} value={subCategory} onChange={(value) => setSubCategory(value ?? '')} placeholder="Choose category" />
          </Field>
          {isOwnerReceipt && <>
            <Field label="Building"><Combobox options={buildings.map((building) => ({ value: building.id, label: buildingName(building, ownersById), sublabel: building.location }))} value={buildingId} onChange={(value) => { setBuildingId(value); setMoldId(undefined) }} placeholder="Choose building" /></Field>
            <Field label="Floor"><Combobox options={buildingMolds.map((mold) => ({ value: mold.id, label: mold.floorName }))} value={moldId} onChange={setMoldId} disabled={!buildingId} placeholder={buildingId ? 'Choose floor' : 'Choose building first'} /></Field>
          </>}
          {needsWorker && <Field label="Worker"><Combobox options={workers.map((worker) => ({ value: worker.id, label: worker.name, sublabel: worker.type }))} value={workerId} onChange={setWorkerId} placeholder="Choose worker" /></Field>}
          {needsWorker && worker && <p className="rounded-md border bg-muted/30 p-2 text-xs">Current worker balance: <MoneyText value={balance ?? 0} kind="balance" /></p>}
          {isOwnerReceipt && buildingId && <p className="rounded-md border bg-muted/30 p-2 text-xs">Floor due: <MoneyText value={floor ? moldOutstanding(floor, transactions) : 0} kind="outstanding" /></p>}
          {needsMaterial && <Field label="Material"><Input value={materialDescription} onChange={(event) => setMaterialDescription(event.target.value)} /></Field>}
          {needsOtherType && <Field label="Expense type"><Combobox options={otherTypes.map((type) => ({ value: type.name, label: type.name }))} value={otherExpenseType} onChange={setOtherExpenseType} placeholder="Choose type" /></Field>}
          <Field label="Date"><Input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></Field>
          <Field label="Amount"><Input type="number" min="0.01" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
          <Field label="Description"><Input value={description} onChange={(event) => setDescription(event.target.value)} /></Field>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="button" disabled={busy || !valid} onClick={save}>{busy ? 'Saving…' : 'Save changes'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
