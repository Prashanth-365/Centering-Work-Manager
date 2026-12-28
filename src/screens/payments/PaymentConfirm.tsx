import * as React from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { FormScaffold } from '@/components/FormScaffold'
import { createFinancePayment } from '@/lib/repo'
import { SUBCATEGORY_FIELDS, paymentCategoryLabel } from '@/lib/constants'
import type { SettlementStatus, SubCategory, SyncedTransaction } from '@/lib/types'
import { MoneyText } from '@/components/MoneyText'
import { formatDate } from '@/lib/dates'
import { toast } from '@/lib/toast'
import { useAttendanceForWorker, useSettings, useTransactionsForWorker, useWorker } from '@/lib/hooks'
import { workerBalance } from '@/lib/compute/balance'
import type { WeekStart } from '@/lib/dates'

export function PaymentConfirm() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const suggestion = params.get('suggestion') ?? 'pending'
  const [status, setStatus] = React.useState<'success' | 'pending' | 'failed'>(suggestion === 'success' || suggestion === 'failed' ? suggestion : 'pending')
  const [saving, setSaving] = React.useState(false)
  const category = params.get('category') as SubCategory
  const amount = Number(params.get('amount'))
  const date = params.get('date') ?? ''
  const source = params.get('source') === 'upiInApp' ? 'upiInApp' : 'manualOnline'
  const isUpi = params.get('upi') === '1' || source === 'upiInApp'
  const returnTo = params.get('returnTo')
  const workerId = params.get('workerId') || undefined
  const worker = useWorker(workerId)
  const attendance = useAttendanceForWorker(workerId)
  const workerTransactions = useTransactionsForWorker(workerId)
  const settings = useSettings()
  const balance = worker ? workerBalance(worker, attendance, workerTransactions, (settings.weekStartsOn ?? 1) as WeekStart).balance : undefined

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!Number.isFinite(amount) || amount <= 0 || !category) { toast.error('Online payment details are incomplete.'); return }
    if (category === 'OwnerReceipt') { toast.error('Owner receipts must be recorded as cash.'); return }
    const fields = SUBCATEGORY_FIELDS[category] ?? []
    if (fields.includes('worker') && !params.get('workerId') || fields.includes('building') && (!params.get('buildingId') || !params.get('moldId')) || fields.includes('materialDescription') && !params.get('material')?.trim() || fields.includes('otherExpenseType') && !params.get('otherType')) {
      toast.error('Payment assignment details are incomplete.'); return
    }
    setSaving(true)
    try {
      const workerId = params.get('workerId') || undefined
      const buildingId = params.get('buildingId') || undefined
      const moldId = params.get('moldId') || undefined
      const materialDescription = params.get('material') || undefined
      const otherExpenseType = params.get('otherType') || undefined
      const entityId = fields.includes('worker') ? workerId : undefined
      const settlementStatus: SettlementStatus = status === 'success' ? 'confirmed' : status === 'failed' ? 'failed' : 'provisional'
      const txn: Omit<SyncedTransaction, 'id' | 'createdAt' | 'updatedAt' | 'firstSeenAt' | 'lastSeenAmount'> = {
        source, settlementMode: 'online', status: settlementStatus, date, dateTime: Date.now(), amount,
        direction: 'debit', txnType: 'debit',
        subCategory: category, typeName: category, description: params.get('note') || undefined,
        assignmentStatus: 'assigned', workerId, buildingId, moldId, materialDescription, otherExpenseType,
        settlementEntityId: entityId || undefined, payeeVpa: params.get('vpa') || undefined,
        payeeName: params.get('payeeName') || undefined,
      }
      await createFinancePayment(txn)
      toast.success(`Online payment recorded as ${status}.`)
      navigate(returnTo?.startsWith('/payments') ? returnTo : '/payments', { replace: true })
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not record payment.') }
    finally { setSaving(false) }
  }

  return <FormScaffold title="Confirm online payment" subtitle="Returned UPI status is only a suggestion; select the outcome you verified." onSubmit={submit} submitting={saving} submitLabel="Record outcome">
    <div className="space-y-4">
      <div className="rounded-lg border bg-muted/40 p-3"><p className="font-medium">{paymentCategoryLabel(category)} · <MoneyText value={category === 'OwnerReceipt' ? amount : -amount} signed kind={category === 'OwnerReceipt' ? 'received' : 'paid'} /></p><p className="text-xs text-muted-foreground">{formatDate(date)} · {params.get('payeeName') || params.get('workerId') || ''}</p>{isUpi && <p className="mt-1 text-xs text-muted-foreground">Returned status cue: {suggestion}. It is never treated as proof of payment.</p>}</div>
      {worker && balance !== undefined && <p className="rounded-lg border bg-muted/30 p-3 text-xs">Current worker balance: <MoneyText value={balance} kind="balance" /></p>}
      <div className="grid grid-cols-1 gap-2">{(['success', 'pending', 'failed'] as const).map((value) => <button key={value} type="button" aria-pressed={status === value} onClick={() => setStatus(value)} className={`rounded-lg border p-3 text-left text-sm ${status === value ? 'border-primary bg-primary/10' : 'border-border'}`}>{value === 'success' ? 'Success — counts now' : value === 'pending' ? 'Pending — awaiting import' : 'Failed — never counts'}</button>)}</div>
    </div>
  </FormScaffold>
}
