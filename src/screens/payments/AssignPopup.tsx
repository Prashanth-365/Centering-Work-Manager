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
import { assignTransaction, createOtherExpenseType, deleteFinanceTransaction, quickCreateWorker, setFinanceSubcategoryValue, setTransactionAlias } from '@/lib/repo'
import { SUBCATEGORY_FIELDS, paymentCategoryLabel } from '@/lib/constants'
import { byId, buildingName } from '@/lib/select'
import { formatDate } from '@/lib/dates'
import { money, moneyTone } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { Building, Mold, OtherExpenseType, Owner, SyncedTransaction, Worker } from '@/lib/types'
import { canAutoAssign, suggestFinanceAssignment } from '@/lib/financeMatching'
import { rankRecentBuildings } from '@/lib/financeMatching'
import type { TransactionAlias } from '@/lib/types'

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
  onNext,
}: AssignPopupProps) {
  const fields = SUBCATEGORY_FIELDS[txn.subCategory] ?? []
  const ownersById = React.useMemo(() => byId(owners), [owners])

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
  }, [txn.id, suggestions.buildingId, suggestions.moldId, suggestions.workerId])

  const buildingMolds = molds.filter((m) => m.buildingId === buildingId)
  const isCredit = txn.direction === 'credit'
  const needsReview = txn.assignmentStatus === 'needsReview'

  const canAssign =
    (!fields.includes('building') || !!buildingId) &&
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
          <DialogTitle className="flex items-center justify-between text-base">
            <span>
              Assign transaction
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                {index + 1} / {total}
              </span>
            </span>
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="icon" className="h-7 w-7" onClick={onNext} aria-label="Previous">
                <ChevronLeft className="size-4" />
              </Button>
              <Button variant="ghost" size="icon" className="h-7 w-7" onClick={onNext} aria-label="Next">
                <ChevronRight className="size-4" />
              </Button>
            </div>
          </DialogTitle>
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
                moneyTone(txn.amount),
              )}
            >
              {isCredit ? (
                <ArrowDownLeft className="size-4" />
              ) : (
                <ArrowUpRight className="size-4" />
              )}
              <span className="tabular">{money(txn.amount)}</span>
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

        {/* Assignment fields */}
        <div className="space-y-2.5">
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
        </div>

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
