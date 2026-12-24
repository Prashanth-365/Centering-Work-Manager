import * as React from 'react'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Field } from '@/components/Field'
import { money } from '@/lib/format'
import { MoneyText } from '@/components/MoneyText'
import { clampSplitPrefill } from '@/lib/paymentSplit'
import { moldOutstanding } from '@/lib/compute/profit'
import { allocateOwnerPaymentSplits } from '@/lib/repo'
import { buildingName } from '@/lib/select'
import type { Building, Mold, Owner, SyncedTransaction } from '@/lib/types'

export function PaymentSplitEditDialog({
  source,
  children,
  transactions,
  buildings,
  owners,
  molds,
  onClose,
  onSaved,
}: {
  source: SyncedTransaction | null
  children: SyncedTransaction[]
  transactions: SyncedTransaction[]
  buildings: Building[]
  owners: Owner[]
  molds: Mold[]
  onClose: () => void
  onSaved: () => void
}) {
  const [allocations, setAllocations] = React.useState<{ buildingId: string; moldId: string; amount: number }[]>([])
  const [saving, setSaving] = React.useState(false)
  const [explicitAdvance, setExplicitAdvance] = React.useState(false)
  const [error, setError] = React.useState('')

  React.useEffect(() => {
    setAllocations(children.map((child) => ({ buildingId: child.buildingId ?? '', moldId: child.moldId ?? '', amount: child.amount })))
    setExplicitAdvance(!!source?.splitAdvanceAmount)
    setError('')
  }, [source?.id, children])

  const total = allocations.reduce((sum, allocation) => sum + allocation.amount, 0)
  const remainder = Math.max(0, (source?.amount ?? 0) - total)
  const canSave = !!source && (allocations.length > 0 || explicitAdvance) && allocations.every((allocation) => {
    const mold = molds.find((item) => item.id === allocation.moldId)
    const existing = children.find((child) => child.moldId === allocation.moldId)
    const outstanding = mold ? moldOutstanding(mold, transactions.filter((row) => row.id !== existing?.id)) + (existing?.amount ?? 0) : 0
    return !!mold && mold.buildingId === allocation.buildingId && allocation.amount > 0 && allocation.amount <= outstanding
  }) && total <= (source?.amount ?? 0) && new Set(allocations.map((allocation) => allocation.moldId)).size === allocations.length

  async function save() {
    if (!source || !canSave) return
    setSaving(true)
    setError('')
    try {
      await allocateOwnerPaymentSplits(source.id, allocations.map((allocation) => {
        const mold = molds.find((item) => item.id === allocation.moldId)!
        return { ...allocation, outstanding: moldOutstanding(mold, transactions) }
      }), { explicitAdvance, replaceExisting: true })
      onSaved()
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update split allocations.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={!!source} onOpenChange={(open) => { if (!open && !saving) onClose() }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>Edit owner payment split</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">Original payment: <MoneyText value={source?.amount ?? 0} kind="received" /> · Allocations: <MoneyText value={total} kind="received" /> · Remaining: <MoneyText value={remainder} kind="outstanding" /></p>
        {allocations.map((allocation, index) => {
          const prior = children.find((child) => child.moldId === allocation.moldId)
          const mold = molds.find((item) => item.id === allocation.moldId)
          const outstanding = mold ? moldOutstanding(mold, transactions.filter((row) => row.id !== prior?.id)) + (prior?.amount ?? 0) : 0
          const others = allocations.reduce((sum, item, otherIndex) => sum + (otherIndex === index ? 0 : item.amount), 0)
          return <div key={index} className="space-y-2 rounded-lg border p-3">
            <div className="grid grid-cols-2 gap-2">
              <Field label="Building"><Combobox options={buildings.map((building) => ({ value: building.id, label: buildingName(building, new Map(owners.map((owner) => [owner.id, owner]))) }))} value={allocation.buildingId || undefined} onChange={(value) => setAllocations((current) => current.map((item, itemIndex) => itemIndex === index ? { buildingId: value ?? '', moldId: '', amount: 0 } : item))} placeholder="Building" /></Field>
              <Field label="Floor"><Combobox options={molds.filter((item) => item.buildingId === allocation.buildingId).map((item) => ({ value: item.id, label: item.floorName }))} value={allocation.moldId || undefined} disabled={!allocation.buildingId} onChange={(value) => {
                const nextMold = molds.find((item) => item.id === value)
                const nextOutstanding = nextMold ? moldOutstanding(nextMold, transactions.filter((row) => row.id !== prior?.id)) + (prior?.amount ?? 0) : 0
                setAllocations((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, moldId: value ?? '', amount: clampSplitPrefill(nextOutstanding, Math.max(0, (source?.amount ?? 0) - others)) } : item))
              }} placeholder="Floor" /></Field>
            </div>
            <div className="grid grid-cols-[1fr_auto] items-end gap-2"><Field label="Amount"><Input type="number" min="0" max={outstanding} step="0.01" value={allocation.amount || ''} onChange={(event) => setAllocations((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, amount: Number(event.target.value) || 0 } : item))} /></Field><Button type="button" variant="ghost" onClick={() => setAllocations((current) => current.filter((_, itemIndex) => itemIndex !== index))}>Remove</Button></div>
            <p className="text-xs text-muted-foreground">Floor outstanding: <MoneyText value={outstanding} kind="outstanding" /></p>
          </div>
        })}
        <Button type="button" variant="outline" onClick={() => setAllocations((current) => [...current, { buildingId: '', moldId: '', amount: 0 }])}>Add floor</Button>
        {remainder > 0 && <label className="flex items-start gap-2 rounded-lg border p-3 text-xs"><input type="checkbox" checked={explicitAdvance} onChange={(event) => setExplicitAdvance(event.target.checked)} /><span>Record <MoneyText value={remainder} kind="received" /> as an explicit unassigned advance.</span></label>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter><Button type="button" variant="outline" disabled={saving} onClick={onClose}>Cancel</Button><Button type="button" disabled={!canSave || saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save split'}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
