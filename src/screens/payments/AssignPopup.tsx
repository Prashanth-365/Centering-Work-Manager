import * as React from 'react'
import { ArrowDownLeft, ArrowUpRight, ChevronLeft, ChevronRight, RefreshCw, Tag, Trash2 } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Input } from '@/components/ui/input'
import { Field } from '@/components/Field'
import { allocateOwnerPaymentSplits, assignTransaction, createOtherExpenseType, deleteFinanceTransaction, quickCreateWorker, setFinanceSubcategoryValue, setTransactionAlias } from '@/lib/repo'
import { SUBCATEGORY_FIELDS, paymentCategoryLabel } from '@/lib/constants'
import { byId, buildingName } from '@/lib/select'
import { formatDate } from '@/lib/dates'
import { money, moneyTone } from '@/lib/format'
import { MoneyText } from '@/components/MoneyText'
import { cn } from '@/lib/utils'
import type { Building, Mold, OtherExpenseType, Owner, SyncedTransaction, Worker } from '@/lib/types'
import { canAutoAssign, suggestFinanceAssignment } from '@/lib/financeMatching'
import { rankRecentBuildings } from '@/lib/financeMatching'
import type { TransactionAlias } from '@/lib/types'
import { clampSplitPrefill } from '@/lib/paymentSplit'
import { moldOutstanding } from '@/lib/compute/profit'
import { useAllTransactions } from '@/lib/hooks'

/** Tries to match a tag against entity lists and returns a suggested id/value. */
function matchTag(
  tag: string,
  buildings: Building[],
  owners: Owner[],
  workers: Worker[],
  molds: Mold[],
  ownersById: Map<string, Owner>,
): {
  buildingId?: string
  moldId?: string
  workerId?: string
} {
  const t = tag.toLowerCase()

  const worker = workers.find((w) => w.name.toLowerCase().includes(t))
  if (worker) return { workerId: worker.id }

  const owner = owners.find((o) => o.name.toLowerCase().includes(t))
  if (owner) {
    const b = buildings.find((b) => b.ownerId === owner.id)
    if (b) return { buildingId: b.id }
  }

  const building = buildings.find(
    (b) =>
      b.location?.toLowerCase().includes(t) ||
      buildingName(b, ownersById).toLowerCase().includes(t),
  )
  if (building) return { buildingId: building.id }

  const mold = molds.find((m) => m.floorName.toLowerCase().includes(t))
  if (mold) return { moldId: mold.id }

  return {}
}

/** Merge a set of tag suggestions, first match wins per field. */
function suggestFromTags(
  tags: string[],
  buildings: Building[],
  owners: Owner[],
  workers: Worker[],
  molds: Mold[],
  ownersById: Map<string, Owner>,
) {
  let out: { buildingId?: string; moldId?: string; workerId?: string } = {}
  for (const tag of tags) {
    const m = matchTag(tag, buildings, owners, workers, molds, ownersById)
    if (!out.buildingId && m.buildingId) out = { ...out, buildingId: m.buildingId }
    if (!out.moldId && m.moldId) out = { ...out, moldId: m.moldId }
    if (!out.workerId && m.workerId) out = { ...out, workerId: m.workerId }
  }
  return out
}

interface AssignPopupProps {
  txn: SyncedTransaction
  index: number
  total: number
  buildings: Building[]
  owners: Owner[]
  workers: Worker[]
  molds: Mold[]
  otherTypes: OtherExpenseType[]
  aliases: TransactionAlias[]
  onDelete: () => void
  onClose: () => void
  onPrevious: () => void
  onNext: () => void
}

export function AssignPopup({
  txn,
  index,
  total,
  buildings,
  owners,
  workers,
  molds,
  otherTypes,
  aliases,
  onDelete,
  onClose,
  onPrevious,
  onNext,
}: AssignPopupProps) {
  const fields = SUBCATEGORY_FIELDS[txn.subCategory] ?? []
  const ownersById = React.useMemo(() => byId(owners), [owners])
  const allTransactions = useAllTransactions()

  const financeSuggestion = React.useMemo(() => suggestFinanceAssignment(txn, { buildings, owners, workers, molds, aliases }), [txn, buildings, owners, workers, molds, aliases])
  const suggestions = React.useMemo(
    () => financeSuggestion.confidence !== 'none' ? financeSuggestion : suggestFromTags(txn.tags ?? [], buildings, owners, workers, molds, ownersById),
    [financeSuggestion, txn.tags, txn.id, buildings, owners, workers, molds, ownersById],
  )

  const [buildingId, setBuildingId] = React.useState(txn.buildingId ?? suggestions.buildingId)
  const [moldId, setMoldId] = React.useState(txn.moldId ?? suggestions.moldId)
  const [workerId, setWorkerId] = React.useState(txn.workerId ?? suggestions.workerId)
  const [material, setMaterial] = React.useState(txn.materialDescription ?? txn.description ?? '')
  const [otherType, setOtherType] = React.useState(txn.otherExpenseType)
  const [saving, setSaving] = React.useState(false)
  const [aliasSaved, setAliasSaved] = React.useState(false)
  const [error, setError] = React.useState('')
  const [splitMode, setSplitMode] = React.useState(false)
  const [explicitAdvance, setExplicitAdvance] = React.useState(false)
  const [allocations, setAllocations] = React.useState<{ buildingId: string; moldId: string; amount: number }[]>([])

  // Reset assignment fields when the selected transaction or suggestions change.
  React.useEffect(() => {
    setBuildingId(txn.buildingId ?? suggestions.buildingId)
    setMoldId(txn.moldId ?? suggestions.moldId)
    setWorkerId(txn.workerId ?? suggestions.workerId)
    setMaterial(txn.materialDescription ?? txn.description ?? '')
    setOtherType(txn.otherExpenseType)
    setSaving(false)
    setAliasSaved(false)
    setError('')
    setSplitMode(false)
    setExplicitAdvance(false)
    setAllocations([])
  }, [txn.id, suggestions.buildingId, suggestions.moldId, suggestions.workerId])

  const buildingMolds = molds.filter((m) => m.buildingId === buildingId)
  const isCredit = txn.direction === 'credit'
  const needsReview = txn.assignmentStatus === 'needsReview'
  const splitChildren = allTransactions.filter((row) => row.splitGroupId === txn.splitGroupId && row.splitRole === 'child')
  const splitAssigned = splitChildren.reduce((sum, row) => sum + row.amount, 0)
  const splitRemaining = Math.max(0, txn.amount - splitAssigned)
  const allocationTotal = allocations.reduce((sum, row) => sum + row.amount, 0)
  const allocationRemainder = Math.max(0, splitRemaining - allocationTotal)

  const canAssign =
    (!fields.includes('building') || !!buildingId) &&
    (!fields.includes('mold') || !!moldId) &&
    (!fields.includes('worker') || !!workerId) &&
    (!fields.includes('materialDescription') || material.trim().length > 0) &&
    (!fields.includes('otherExpenseType') || !!otherType)

  async function doAssign() {
    setSaving(true)
    setError('')
    try {
      const patch: Partial<SyncedTransaction> = {}
      if (fields.includes('building')) patch.buildingId = buildingId
      if (fields.includes('mold')) patch.moldId = moldId
      if (fields.includes('worker')) patch.workerId = workerId
      if (fields.includes('materialDescription')) patch.materialDescription = material.trim()
      if (fields.includes('otherExpenseType')) patch.otherExpenseType = otherType
      await assignTransaction(txn.id, patch)
      const aliasTarget = fields.includes('building')
        ? owners.find((owner) => owner.id === buildings.find((building) => building.id === buildingId)?.ownerId)?.id
        : fields.includes('worker') ? workerId : undefined
      if (txn.financeCategory && txn.financeSubcategory && aliasTarget) {
        await setTransactionAlias({
          financeCategory: txn.financeCategory,
          financeSubcategory: txn.financeSubcategory,
          constructionCategory: txn.subCategory as import('@/lib/types').SubCategory,
          targetType: fields.includes('building') ? 'owner' : 'worker',
          targetId: aliasTarget,
        })
      }
      if (txn.financeSubcategory && (txn.subCategory === 'Material' || txn.subCategory === 'OtherExpense')) {
        await setFinanceSubcategoryValue(txn.subCategory, txn.financeSubcategory)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not assign transaction.')
      setSaving(false)
      throw e
    }
  }

  async function doSplit() {
    if (!allocations.length && !explicitAdvance) {
      setError('Add a floor allocation or explicitly record the remainder as an advance.')
      return
    }
    setSaving(true)
    setError('')
    try {
      await allocateOwnerPaymentSplits(txn.id, allocations.map((allocation) => {
        const mold = molds.find((item) => item.id === allocation.moldId)
        if (!mold) throw new Error('Choose a valid floor for every allocation.')
        return { ...allocation, outstanding: moldOutstanding(mold, allTransactions) }
      }), { explicitAdvance })
      onNext()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not split owner payment.')
    } finally {
      setSaving(false)
    }
  }

  function addAllocation() {
    setAllocations((current) => [...current, { buildingId: '', moldId: '', amount: 0 }])
  }

  const duplicateAllocationTarget = allocations.some((allocation, index) => !!allocation.moldId && allocations.some((other, otherIndex) => otherIndex !== index && other.moldId === allocation.moldId))

  async function doAutoAssign() {
    if (!canAutoAssign(txn, financeSuggestion)) return
    setSaving(true)
    setError('')
    try {
      await assignTransaction(txn.id, { buildingId: financeSuggestion.buildingId, moldId: financeSuggestion.moldId, workerId: financeSuggestion.workerId })
      onNext()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not assign transaction.')
      setSaving(false)
    }
  }

  async function saveAlias() {
    if (!txn.financeCategory || !txn.financeSubcategory) return
    const targetId = fields.includes('building')
      ? owners.find((owner) => owner.id === buildings.find((building) => building.id === buildingId)?.ownerId)?.id
      : fields.includes('worker') ? workerId : undefined
    if (!targetId) return
    try { await setTransactionAlias({
      financeCategory: txn.financeCategory,
      financeSubcategory: txn.financeSubcategory,
      constructionCategory: txn.subCategory as import('@/lib/types').SubCategory,
      targetType: fields.includes('building') ? 'owner' : 'worker',
      targetId,
    }); setAliasSaved(true) } catch (e) { setError(e instanceof Error ? e.message : 'Could not save alias.') }
  }

  async function assignAndNext() {
    try { await doAssign(); onNext() } catch { /* the dialog displays the write error */ }
  }

  async function assignAndClose() {
    try { await doAssign(); onClose() } catch { /* the dialog displays the write error */ }
  }

  const hasSuggestion =
    (!!suggestions.buildingId && fields.includes('building')) ||
    (!!suggestions.moldId && fields.includes('mold')) ||
    (!!suggestions.workerId && fields.includes('worker'))

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <div className="flex items-center justify-between pr-8">
            <DialogTitle className="text-base">Assign transaction <span className="ml-2 text-xs font-normal text-muted-foreground">{index + 1} / {total}</span></DialogTitle>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="icon" className="h-8 w-8" onClick={onPrevious} aria-label="Previous transaction"><ChevronLeft className="size-4" /></Button>
              <Button variant="outline" size="icon" className="h-8 w-8" onClick={onNext} aria-label="Next transaction"><ChevronRight className="size-4" /></Button>
            </div>
          </div>
        </DialogHeader>

        {/* Transaction summary */}
        <div className="rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-sm">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1">
                <Badge variant={isCredit ? 'success' : 'secondary'} className="text-xs">
                  {paymentCategoryLabel(txn.subCategory)}
                </Badge>
                {needsReview && (
                  <Badge variant="warning" className="text-xs">
                    <RefreshCw className="size-3" />
                    amount changed
                  </Badge>
                )}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{formatDate(txn.date)}</p>
              {txn.description && (
                <p className="mt-0.5 text-xs text-foreground/80">{txn.description}</p>
              )}
              {(txn.tags ?? []).length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {txn.tags!.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-0.5 rounded-full border border-border bg-secondary px-2 py-0.5 text-[10px] font-medium text-secondary-foreground"
                    >
                      <Tag className="size-2.5" />
                      {tag}
                    </span>
                  ))}
                </div>
              )}
            </div>
            <div
              className={cn(
                'flex shrink-0 items-center gap-1 font-bold',
                moneyTone(txn.amount, isCredit ? 'received' : 'paid'),
              )}
            >
              {isCredit ? (
                <ArrowDownLeft className="size-4" />
              ) : (
                <ArrowUpRight className="size-4" />
              )}
              <MoneyText value={txn.amount} kind={isCredit ? 'received' : 'paid'} className="tabular" />
            </div>
          </div>
        </div>

        {txn.financeCategory && <p className="text-xs text-muted-foreground">Finance category: {txn.financeCategory}{txn.financeSubcategory ? ` · ${txn.financeSubcategory}` : ''}</p>}
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        {hasSuggestion && (
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            <Tag className="size-3 text-primary" />
            Pre-filled from tags — review before assigning.
          </p>
        )}

        {txn.subCategory === 'OwnerReceipt' && <div className="flex items-center justify-between rounded-lg border p-3">
          <div><p className="text-sm font-medium">Allocate across floors</p><p className="text-xs text-muted-foreground">Create one receipt per selected floor.</p></div>
          <button type="button" role="switch" aria-checked={splitMode} onClick={() => setSplitMode((value) => !value)} className={`relative h-6 w-11 rounded-full transition ${splitMode ? 'bg-primary' : 'bg-input'}`}><span className={`absolute top-0.5 size-5 rounded-full bg-white transition ${splitMode ? 'left-5' : 'left-0.5'}`} /></button>
        </div>}

        {splitMode && txn.subCategory === 'OwnerReceipt' ? <div className="space-y-3 rounded-xl border p-3">
          <div className="flex items-center justify-between text-xs"><span className="text-muted-foreground">Payment remaining</span><strong><MoneyText value={splitRemaining} kind="received" /></strong></div>
          {allocations.map((allocation, index) => {
            const selectedMold = molds.find((item) => item.id === allocation.moldId)
            const oldChildAmount = splitChildren.find((child) => child.buildingId === allocation.buildingId && child.moldId === allocation.moldId)?.amount ?? 0
            const outstanding = selectedMold ? moldOutstanding(selectedMold, allTransactions) + oldChildAmount : 0
            const otherAllocations = allocations.reduce((sum, item, itemIndex) => sum + (itemIndex === index ? 0 : item.amount), 0)
            const maxAmount = Math.min(outstanding, Math.max(0, splitRemaining - otherAllocations))
            return <div key={index} className="space-y-2 rounded-lg bg-muted/30 p-2.5">
              <div className="grid grid-cols-2 gap-2">
                <Field label="Building"><Combobox options={rankRecentBuildings(buildings, molds).map((building) => ({ value: building.id, label: buildingName(building, ownersById), sublabel: building.location }))} value={allocation.buildingId || undefined} onChange={(value) => setAllocations((current) => current.map((item, itemIndex) => itemIndex === index ? { buildingId: value ?? '', moldId: '', amount: 0 } : item))} placeholder="Building" /></Field>
                <Field label="Floor"><Combobox options={molds.filter((mold) => mold.buildingId === allocation.buildingId && !splitChildren.some((child) => child.moldId === mold.id)).map((mold) => ({ value: mold.id, label: mold.floorName }))} value={allocation.moldId || undefined} onChange={(value) => {
                  const selected = molds.find((mold) => mold.id === value)
                  const receivable = selected ? moldOutstanding(selected, allTransactions) + (splitChildren.find((child) => child.buildingId === allocation.buildingId && child.moldId === value)?.amount ?? 0) : 0
                  const remaining = Math.max(0, splitRemaining - otherAllocations)
                  setAllocations((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, moldId: value ?? '', amount: clampSplitPrefill(receivable, remaining) } : item))
                }} disabled={!allocation.buildingId} placeholder="Floor" /></Field>
              </div>
              <div className="grid grid-cols-[1fr_auto] items-end gap-2"><Field label="Allocation"><Input type="number" min="0" max={maxAmount} step="0.01" value={allocation.amount || ''} onChange={(event) => setAllocations((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, amount: Number(event.target.value) || 0 } : item))} /></Field><Button type="button" size="sm" variant="ghost" onClick={() => setAllocations((current) => current.filter((_, itemIndex) => itemIndex !== index))}>Remove</Button></div>
              <p className="text-[11px] text-muted-foreground">Current outstanding: <MoneyText value={outstanding} kind="outstanding" /></p>
            </div>
          })}
          <Button type="button" variant="outline" className="w-full" onClick={addAllocation}>Add another floor</Button>
          <div className="flex items-center justify-between rounded-lg bg-muted/40 p-2.5 text-sm"><span>Remaining after allocations</span><strong><MoneyText value={allocationRemainder} kind="received" /></strong></div>
          {allocationRemainder > 0 && <label className="flex items-start gap-2 rounded-lg border border-amber-500/30 p-2.5 text-xs"><input type="checkbox" checked={explicitAdvance} onChange={(event) => setExplicitAdvance(event.target.checked)} className="mt-0.5" /><span>Record the remaining <MoneyText value={allocationRemainder} kind="received" /> as an explicit unassigned advance.</span></label>}
          {duplicateAllocationTarget && <p className="text-xs text-destructive">A floor can only appear once per split.</p>}
          <Button type="button" className="w-full" disabled={!allocations.length && !explicitAdvance || duplicateAllocationTarget || allocations.some((allocation) => !allocation.buildingId || !allocation.moldId || allocation.amount <= 0) || saving} onClick={() => void doSplit()}>{saving ? 'Saving allocations…' : 'Save floor allocations'}</Button>
        </div> : <div className="space-y-2.5">
          {fields.includes('building') && (
            <Field label="Building">
              <Combobox
                options={rankRecentBuildings(buildings, molds).map((b) => ({
                  value: b.id,
                  label: buildingName(b, ownersById),
                  sublabel: b.location,
                }))}
                value={buildingId}
                onChange={(v) => {
                  setBuildingId(v)
                  setMoldId(undefined)
                }}
                placeholder="Assign building"
                invalid={!buildingId}
              />
            </Field>
          )}
          {fields.includes('mold') && (
            <Field label="Floor / mold">
              <Combobox
                options={buildingMolds.map((m) => ({ value: m.id, label: m.floorName }))}
                value={moldId}
                onChange={setMoldId}
                placeholder={buildingId ? 'Floor (optional)' : 'Pick building first'}
                disabled={!buildingId}
                allowClear
              />
            </Field>
          )}
          {fields.includes('worker') && (
            <Field label="Worker">
              <Combobox
                options={workers.map((w) => ({ value: w.id, label: w.name, sublabel: w.type }))}
                value={workerId}
                onChange={setWorkerId}
                onCreate={quickCreateWorker}
                placeholder="Assign worker"
                invalid={!workerId}
              />
            </Field>
          )}
          {fields.includes('materialDescription') && (
            <Field label="Material">
              <Input
                value={material}
                onChange={(e) => setMaterial(e.target.value)}
                placeholder="e.g. Plywood sheets, nails…"
              />
            </Field>
          )}
          {fields.includes('otherExpenseType') && (
            <Field label="Expense type">
              <Combobox
                options={otherTypes.map((t) => ({ value: t.name, label: t.name }))}
                value={otherType}
                onChange={setOtherType}
                onCreate={async (label) => {
                  await createOtherExpenseType(label)
                  return label
                }}
                placeholder="FinanceCost / Theft / add…"
                invalid={!otherType}
              />
            </Field>
          )}
          {fields.length === 0 && (
            <p className="text-xs text-muted-foreground">
              Unknown subcategory &ldquo;{txn.subCategory}&rdquo; — assign to acknowledge.
            </p>
          )}
        </div>}

        <div className="flex flex-wrap gap-2">
          {canAutoAssign(txn, financeSuggestion) && <Button onClick={doAutoAssign} disabled={saving} size="sm">Auto-assign safe match</Button>}
          {!!txn.financeCategory && !!txn.financeSubcategory && (fields.includes('building') || fields.includes('worker')) && <Button variant="outline" size="sm" disabled={aliasSaved || (fields.includes('building') ? !buildingId : !workerId)} onClick={saveAlias}>{aliasSaved ? 'Alias saved' : 'Save as alias'}</Button>}
          <Button variant="ghost" size="sm" onClick={async () => { try { await deleteFinanceTransaction(txn.id); onDelete() } catch (e) { setError(e instanceof Error ? e.message : 'Could not delete transaction.') } }}><Trash2 className="size-4" /> Delete</Button>
          <Button
            onClick={assignAndNext}
            disabled={!canAssign || saving}
            className="flex-1"
            size="sm"
          >
            Assign &amp; next
          </Button>
          <Button
            onClick={assignAndClose}
            disabled={!canAssign || saving}
            variant="secondary"
            className="flex-1"
            size="sm"
          >
            Assign &amp; close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
