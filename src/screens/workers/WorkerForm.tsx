import * as React from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Check, Pencil, QrCode, Trash2, X } from 'lucide-react'
import { FormScaffold } from '@/components/FormScaffold'
import { PhotoPicker } from '@/components/PhotoPicker'
import { Field } from '@/components/Field'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useSettings, useWorker } from '@/lib/hooks'
import {
  createWorker,
  deleteWorker,
  editWorkerFoodAmount,
  editWorkerWage,
  removeWorkerFoodAmount,
  removeWorkerWage,
  setWorkerFoodAmount,
  setWorkerWage,
  updateWorker,
} from '@/lib/repo'
import { currentWage } from '@/lib/compute/wage'
import { FOOD_MODES, WORKER_TYPES } from '@/lib/constants'
import { formatDate, todayISO } from '@/lib/dates'
import { money } from '@/lib/format'
import { toast } from '@/lib/toast'
import { CameraPermissionDeniedError, openCameraSettings, scanPayeeVpa } from '@/lib/native'
import type { FoodMode, WorkerType } from '@/lib/types'
import { cn } from '@/lib/utils'

export function WorkerForm() {
  const { id } = useParams()
  const editing = !!id
  const existing = useWorker(id)
  const settings = useSettings()
  const navigate = useNavigate()

  const [name, setName] = React.useState('')
  const [type, setType] = React.useState<WorkerType>('Helper')
  const [wage, setWage] = React.useState('')
  const [wageEffective, setWageEffective] = React.useState(todayISO())
  const [phone, setPhone] = React.useState('')
  const [vpa, setVpa] = React.useState('')
  const [payeeName, setPayeeName] = React.useState('')
  const [bankLabel, setBankLabel] = React.useState('')
  const [active, setActive] = React.useState(true)
  const [photo, setPhoto] = React.useState<Blob>()
  const [notes, setNotes] = React.useState('')
  const [foodMode, setFoodMode] = React.useState<FoodMode>('meal')
  const [breakfast, setBreakfast] = React.useState('')
  const [lunch, setLunch] = React.useState('')
  const [perDay, setPerDay] = React.useState('')
  const [perWeek, setPerWeek] = React.useState('')
  const [maxDays, setMaxDays] = React.useState('')
  const [error, setError] = React.useState('')
  const [upiError, setUpiError] = React.useState('')
  const [saving, setSaving] = React.useState(false)
  const [confirmDel, setConfirmDel] = React.useState(false)
  // Inline wage-history editing (edit existing entry by its original date).
  const [editEntry, setEditEntry] = React.useState<string | null>(null)
  const [editWage, setEditWage] = React.useState('')
  const [editDate, setEditDate] = React.useState('')
  const [delEntry, setDelEntry] = React.useState<string | null>(null)
  // Inline food-history editing
  const [foodHistMode, setFoodHistMode] = React.useState<FoodMode>('meal')
  const [foodHistBreakfast, setFoodHistBreakfast] = React.useState('')
  const [foodHistLunch, setFoodHistLunch] = React.useState('')
  const [foodHistPerDay, setFoodHistPerDay] = React.useState('')
  const [foodHistPerWeek, setFoodHistPerWeek] = React.useState('')
  const [foodHistMaxDays, setFoodHistMaxDays] = React.useState('')
  const [foodEffective, setFoodEffective] = React.useState(todayISO())
  // Edit existing entry
  const [editFoodEntry, setEditFoodEntry] = React.useState<string | null>(null)
  const [editFoodMode, setEditFoodMode] = React.useState<FoodMode>('meal')
  const [editFoodBreakfast, setEditFoodBreakfast] = React.useState('')
  const [editFoodLunch, setEditFoodLunch] = React.useState('')
  const [editFoodPerDay, setEditFoodPerDay] = React.useState('')
  const [editFoodPerWeek, setEditFoodPerWeek] = React.useState('')
  const [editFoodMaxDays, setEditFoodMaxDays] = React.useState('')
  const [editFoodDate, setEditFoodDate] = React.useState('')
  const [delFoodEntry, setDelFoodEntry] = React.useState<string | null>(null)
  const loaded = React.useRef(false)
  const seeded = React.useRef(false)

  // Seed food defaults for a NEW worker once settings load.
  React.useEffect(() => {
    if (!editing && !seeded.current && settings) {
      seeded.current = true
      setBreakfast(String(settings.defaultFoodBreakfast))
      setLunch(String(settings.defaultFoodLunch))
      setPerDay(String(settings.defaultFoodPerDay))
      setPerWeek(String(settings.defaultFoodPerWeek))
      setMaxDays(String(settings.defaultMaxDaysPerWeek))
    }
  }, [editing, settings])

  React.useEffect(() => {
    if (existing && !loaded.current) {
      loaded.current = true
      setName(existing.name)
      setType(existing.type)
      setWage(String(currentWage(existing)))
      // A new edit defaults to taking effect today (past work keeps its old rate).
      setWageEffective(todayISO())
      setPhone(existing.phone ?? '')
      setVpa(existing.vpa ?? '')
      setPayeeName(existing.payeeName ?? '')
      setBankLabel(existing.bankLabel ?? '')
      setActive(existing.active)
      setPhoto(existing.photoThumb)
      setNotes(existing.notes ?? '')
      setFoodMode(existing.foodMode)
      setBreakfast(String(existing.foodBreakfast))
      setLunch(String(existing.foodLunch))
      setPerDay(String(existing.foodPerDay ?? ''))
      setPerWeek(String(existing.foodPerWeek ?? ''))
      setMaxDays(String(existing.maxDaysPerWeek))
    }
  }, [existing])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim()) {
      setError('Name is required')
      return
    }
    setSaving(true)
    try {
      const wageNum = wage ? Number(wage) : 0
      const common = {
        name: name.trim(),
        type,
        phone: phone.trim() || undefined,
        vpa: vpa.trim() || undefined,
        payeeName: payeeName.trim() || undefined,
        bankLabel: bankLabel.trim() || undefined,
        active,
        photoThumb: photo,
        notes: notes.trim() || undefined,
        foodMode,
        foodBreakfast: breakfast ? Number(breakfast) : 0,
        foodLunch: lunch ? Number(lunch) : 0,
        foodPerDay: perDay ? Number(perDay) : undefined,
        foodPerWeek: perWeek ? Number(perWeek) : undefined,
        maxDaysPerWeek: maxDays ? Number(maxDays) : 10,
      }
      if (editing && existing) {
        await updateWorker(id!, common)
        // Changing the displayed rate appends a new effective-dated entry (§7).
        if (wageNum !== currentWage(existing)) {
          await setWorkerWage(id!, wageNum, wageEffective || todayISO())
        }
        navigate(`/workers/${id}`, { replace: true })
      } else {
        const newId = await createWorker({
          ...common,
          dailyWage: wageNum,
          effectiveFrom: wageEffective || todayISO(),
        })
        navigate(`/workers/${newId}`, { replace: true })
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save worker')
    } finally {
      setSaving(false)
    }
  }

  function startEditWage(effectiveFrom: string, dailyWage: number) {
    setEditEntry(effectiveFrom)
    setEditWage(String(dailyWage))
    setEditDate(effectiveFrom)
  }

  async function saveEditWage() {
    if (!id || editEntry == null) return
    const amount = Number(editWage)
    if (!editDate || !Number.isFinite(amount) || amount <= 0) {
      toast.error('Enter a valid wage and date')
      return
    }
    await editWorkerWage(id, editEntry, amount, editDate)
    toast.success('Wage updated — affected attendance recomputed')
    setEditEntry(null)
  }

  async function deleteWage(effectiveFrom: string) {
    if (!id) return
    await removeWorkerWage(id, effectiveFrom)
    toast.success('Wage removed — affected attendance recomputed')
    setDelEntry(null)
  }

  return (
    <FormScaffold
      title={editing ? 'Edit worker' : 'New worker'}
      onSubmit={submit}
      submitting={saving}
      footerExtra={
        editing ? (
          <Button type="button" variant="outline" size="lg" onClick={() => setConfirmDel(true)}>
            <Trash2 className="size-4" />
          </Button>
        ) : undefined
      }
    >
      <PhotoPicker value={photo} onChange={setPhoto} name={name || 'Worker'} />

      <Field label="Name" required error={error}>
        {(fid) => (
          <Input
            id={fid}
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              setError('')
            }}
            placeholder="Worker name"
          />
        )}
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Type">
          <Select value={type} onValueChange={(v) => setType(v as WorkerType)}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {WORKER_TYPES.map((t) => (
                <SelectItem key={t} value={t}>
                  {t}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="Phone">
          {(fid) => (
            <Input id={fid} type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Mobile" />
          )}
        </Field>
      </div>

      <div className="space-y-2 rounded-xl border border-border bg-card p-3.5">
        <p className="text-sm font-semibold">UPI payee details</p>
        <Field label="UPI ID">
          {(fid) => <Input id={fid} value={vpa} onChange={(e) => setVpa(e.target.value)} placeholder="name@bank" autoCapitalize="none" />}
        </Field>
        <Field label="Payee name">
          {(fid) => <Input id={fid} value={payeeName} onChange={(e) => setPayeeName(e.target.value)} placeholder={name || 'Worker name'} />}
        </Field>
        <Field label="Bank label (optional)">
          {(fid) => <Input id={fid} value={bankLabel} onChange={(e) => setBankLabel(e.target.value)} placeholder="Bank or app name" />}
        </Field>
        <Button type="button" variant="outline" className="w-full" onClick={async () => {
          try { setVpa(await scanPayeeVpa()); setUpiError(''); toast.success('UPI ID read from QR. Verify before saving.') }
          catch (e) {
            if (e instanceof CameraPermissionDeniedError) {
              setUpiError(e.message)
            } else toast.error(e instanceof Error ? e.message : 'Could not scan payment QR.')
          }
        }}><QrCode className="size-4" />Scan UPI QR</Button>
        {upiError.includes('Camera permission') && <div className="space-y-2"><p className="text-sm text-destructive">{upiError}</p><Button type="button" variant="outline" onClick={() => void openCameraSettings().catch(() => toast.error('Could not open app settings.'))}>Open app settings</Button></div>}
      </div>

      {/* Daily wage — effective-dated history (§7). */}
      <div className="space-y-3 rounded-xl border border-border bg-card p-3.5">
        <p className="text-sm font-semibold">Daily wage</p>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Amount" required>
            {(fid) => (
              <Input
                id={fid}
                type="number"
                inputMode="decimal"
                value={wage}
                onChange={(e) => setWage(e.target.value)}
                placeholder="₹"
              />
            )}
          </Field>
          <Field label="Effective from" hint="Past work keeps its old rate">
            {(fid) => (
              <Input id={fid} type="date" value={wageEffective} onChange={(e) => setWageEffective(e.target.value)} />
            )}
          </Field>
        </div>
        {editing && existing && (existing.wageHistory ?? []).length > 0 && (
          <div className="space-y-1.5 border-t border-border pt-2">
            <p className="text-xs font-medium text-muted-foreground">
              Rate history · current {money(currentWage(existing))}/day
            </p>
            {[...(existing.wageHistory ?? [])]
              .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))
              .map((w) =>
                editEntry === w.effectiveFrom ? (
                  <div key={w.effectiveFrom} className="flex items-center gap-1.5">
                    <Input
                      type="number"
                      inputMode="decimal"
                      value={editWage}
                      onChange={(e) => setEditWage(e.target.value)}
                      className="h-9 flex-1"
                      placeholder="₹"
                    />
                    <Input
                      type="date"
                      value={editDate}
                      onChange={(e) => setEditDate(e.target.value)}
                      className="h-9 flex-1"
                    />
                    <Button type="button" size="icon" variant="success" onClick={saveEditWage} aria-label="Save rate">
                      <Check className="size-4" />
                    </Button>
                    <Button type="button" size="icon" variant="ghost" onClick={() => setEditEntry(null)} aria-label="Cancel">
                      <X className="size-4" />
                    </Button>
                  </div>
                ) : (
                  <div key={w.effectiveFrom} className="flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">from {formatDate(w.effectiveFrom)}</span>
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-medium">{money(w.dailyWage)}/day</span>
                      <button
                        type="button"
                        onClick={() => startEditWage(w.effectiveFrom, w.dailyWage)}
                        className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition hover:bg-accent hover:text-foreground"
                        aria-label="Edit rate"
                      >
                        <Pencil className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDelEntry(w.effectiveFrom)}
                        disabled={(existing.wageHistory ?? []).length <= 1}
                        className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive disabled:opacity-30"
                        aria-label="Delete rate"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  </div>
                ),
              )}
            <p className="pt-0.5 text-[11px] text-muted-foreground">
              To add a rate, set Amount + Effective from above and save. Editing or deleting a rate recomputes
              wages on affected attendance.
            </p>
          </div>
        )}
      </div>

      <label className="flex cursor-pointer items-center justify-between rounded-lg border border-border bg-card px-3 py-2.5">
        <span className="text-sm font-medium">Active</span>
        <Switch checked={active} onCheckedChange={setActive} />
      </label>

      {/* Food configuration */}
      <div className="space-y-3 rounded-xl border border-border bg-card p-3.5">
        <p className="text-sm font-semibold">Food</p>
        <div className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1">
          {FOOD_MODES.map((m) => (
            <button
              key={m.value}
              type="button"
              onClick={() => setFoodMode(m.value)}
              className={cn(
                'rounded-lg py-1.5 text-xs font-medium transition',
                foodMode === m.value ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground',
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{FOOD_MODES.find((m) => m.value === foodMode)?.hint}</p>

        {foodMode === 'meal' && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Breakfast (blocks 1 & 2)">
              {(fid) => (
                <Input id={fid} type="number" inputMode="decimal" value={breakfast} onChange={(e) => setBreakfast(e.target.value)} />
              )}
            </Field>
            <Field label="Lunch (blocks 2 & 3)">
              {(fid) => (
                <Input id={fid} type="number" inputMode="decimal" value={lunch} onChange={(e) => setLunch(e.target.value)} />
              )}
            </Field>
          </div>
        )}
        {foodMode === 'fixedPerDay' && (
          <Field label="Food per full day">
            {(fid) => (
              <Input id={fid} type="number" inputMode="decimal" value={perDay} onChange={(e) => setPerDay(e.target.value)} />
            )}
          </Field>
        )}
        {foodMode === 'fixedPerWeek' && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Food per week">
              {(fid) => (
                <Input id={fid} type="number" inputMode="decimal" value={perWeek} onChange={(e) => setPerWeek(e.target.value)} />
              )}
            </Field>
            <Field label="Max days / week">
              {(fid) => (
                <Input id={fid} type="number" inputMode="decimal" value={maxDays} onChange={(e) => setMaxDays(e.target.value)} />
              )}
            </Field>
          </div>
        )}
      </div>

      {/* Food amount history (optional — mirrors wage history) */}
      {editing && existing && (
        <div className="space-y-2 rounded-xl border border-border bg-card p-3.5">
          <p className="text-sm font-semibold">Food amount history</p>
          <p className="text-xs text-muted-foreground">
            Add a food config that takes effect from a date. The most recent entry effective on or before a day is used.
          </p>

          {/* Add new entry form */}
          <div className="space-y-2 rounded-lg border border-dashed border-border p-2.5">
            <div className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1">
              {FOOD_MODES.map((m) => (
                <button key={m.value} type="button" onClick={() => setFoodHistMode(m.value)}
                  className={cn('rounded-lg py-1.5 text-xs font-medium transition',
                    foodHistMode === m.value ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground')}>
                  {m.label}
                </button>
              ))}
            </div>
            {foodHistMode === 'meal' && (
              <div className="grid grid-cols-2 gap-2">
                <Field label="Breakfast">
                  {(fid) => <Input id={fid} type="number" inputMode="decimal" value={foodHistBreakfast} onChange={(e) => setFoodHistBreakfast(e.target.value)} placeholder="₹" />}
                </Field>
                <Field label="Lunch">
                  {(fid) => <Input id={fid} type="number" inputMode="decimal" value={foodHistLunch} onChange={(e) => setFoodHistLunch(e.target.value)} placeholder="₹" />}
                </Field>
              </div>
            )}
            {foodHistMode === 'fixedPerDay' && (
              <Field label="Food per full day">
                {(fid) => <Input id={fid} type="number" inputMode="decimal" value={foodHistPerDay} onChange={(e) => setFoodHistPerDay(e.target.value)} placeholder="₹" />}
              </Field>
            )}
            {foodHistMode === 'fixedPerWeek' && (
              <div className="grid grid-cols-2 gap-2">
                <Field label="Food per week">
                  {(fid) => <Input id={fid} type="number" inputMode="decimal" value={foodHistPerWeek} onChange={(e) => setFoodHistPerWeek(e.target.value)} placeholder="₹" />}
                </Field>
                <Field label="Max days/week">
                  {(fid) => <Input id={fid} type="number" inputMode="decimal" value={foodHistMaxDays} onChange={(e) => setFoodHistMaxDays(e.target.value)} placeholder="10" />}
                </Field>
              </div>
            )}
            <div className="flex items-end gap-2">
              <Field label="Effective from">
                {(fid) => (
                  <input id={fid} type="date" value={foodEffective}
                    onChange={(e) => setFoodEffective(e.target.value)}
                    className="rounded-lg border border-border bg-background px-3 py-1.5 text-sm" />
                )}
              </Field>
              <Button type="button" variant="outline" size="sm"
                disabled={!foodEffective || (
                  foodHistMode === 'meal' ? (!foodHistBreakfast && !foodHistLunch) :
                  foodHistMode === 'fixedPerDay' ? !foodHistPerDay :
                  !foodHistPerWeek
                )}
                onClick={async () => {
                  await setWorkerFoodAmount(existing.id, {
                    effectiveFrom: foodEffective,
                    foodMode: foodHistMode,
                    foodBreakfast: Number(foodHistBreakfast) || 0,
                    foodLunch: Number(foodHistLunch) || 0,
                    foodPerDay: Number(foodHistPerDay) || 0,
                    foodPerWeek: Number(foodHistPerWeek) || 0,
                    maxDaysPerWeek: Number(foodHistMaxDays) || 10,
                  })
                  setFoodHistBreakfast(''); setFoodHistLunch(''); setFoodHistPerDay('')
                  setFoodHistPerWeek(''); setFoodHistMaxDays('')
                  setFoodEffective(todayISO())
                  toast.success('Food entry added')
                }}
              >Add</Button>
            </div>
          </div>

          {/* History list */}
          {(existing.foodHistory ?? []).length > 0 && (
            <div className="mt-1 space-y-1.5">
              {[...(existing.foodHistory ?? [])]
                .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))
                .map((e) =>
                  editFoodEntry === e.effectiveFrom ? (
                    <div key={e.effectiveFrom} className="space-y-2 rounded-lg bg-muted/50 px-2 py-2">
                      <div className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1">
                        {FOOD_MODES.map((m) => (
                          <button key={m.value} type="button" onClick={() => setEditFoodMode(m.value)}
                            className={cn('rounded-lg py-1.5 text-xs font-medium transition',
                              editFoodMode === m.value ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground')}>
                            {m.label}
                          </button>
                        ))}
                      </div>
                      {editFoodMode === 'meal' && (
                        <div className="grid grid-cols-2 gap-2">
                          <Field label="Breakfast">
                            {(fid) => <Input id={fid} type="number" value={editFoodBreakfast} onChange={(ev) => setEditFoodBreakfast(ev.target.value)} />}
                          </Field>
                          <Field label="Lunch">
                            {(fid) => <Input id={fid} type="number" value={editFoodLunch} onChange={(ev) => setEditFoodLunch(ev.target.value)} />}
                          </Field>
                        </div>
                      )}
                      {editFoodMode === 'fixedPerDay' && (
                        <Field label="Food per full day">
                          {(fid) => <Input id={fid} type="number" value={editFoodPerDay} onChange={(ev) => setEditFoodPerDay(ev.target.value)} />}
                        </Field>
                      )}
                      {editFoodMode === 'fixedPerWeek' && (
                        <div className="grid grid-cols-2 gap-2">
                          <Field label="Food per week">
                            {(fid) => <Input id={fid} type="number" value={editFoodPerWeek} onChange={(ev) => setEditFoodPerWeek(ev.target.value)} />}
                          </Field>
                          <Field label="Max days/week">
                            {(fid) => <Input id={fid} type="number" value={editFoodMaxDays} onChange={(ev) => setEditFoodMaxDays(ev.target.value)} />}
                          </Field>
                        </div>
                      )}
                      <div className="flex items-end gap-2">
                        <Field label="Effective from">
                          {(fid) => (
                            <input id={fid} type="date" value={editFoodDate}
                              onChange={(ev) => setEditFoodDate(ev.target.value)}
                              className="rounded-lg border border-border bg-background px-3 py-1.5 text-sm" />
                          )}
                        </Field>
                        <button type="button" onClick={async () => {
                          await editWorkerFoodAmount(existing.id, e.effectiveFrom, {
                            effectiveFrom: editFoodDate,
                            foodMode: editFoodMode,
                            foodBreakfast: Number(editFoodBreakfast) || 0,
                            foodLunch: Number(editFoodLunch) || 0,
                            foodPerDay: Number(editFoodPerDay) || 0,
                            foodPerWeek: Number(editFoodPerWeek) || 0,
                            maxDaysPerWeek: Number(editFoodMaxDays) || 10,
                          })
                          setEditFoodEntry(null)
                          toast.success('Food entry updated')
                        }} className="flex size-7 items-center justify-center rounded-md text-success hover:bg-success/10">
                          <Check className="size-3.5" />
                        </button>
                        <button type="button" onClick={() => setEditFoodEntry(null)}
                          className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted">
                          <X className="size-3.5" />
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div key={e.effectiveFrom} className="flex items-start justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/50">
                      <div className="text-sm">
                        <span className="font-medium capitalize">{e.foodMode === 'meal' ? 'Per meal' : e.foodMode === 'fixedPerDay' ? 'Fixed/day' : 'Fixed/week'}</span>
                        <span className="ml-2 text-xs text-muted-foreground">from {formatDate(e.effectiveFrom)}</span>
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          {e.foodMode === 'meal' && `Breakfast ₹${e.foodBreakfast} · Lunch ₹${e.foodLunch}`}
                          {e.foodMode === 'fixedPerDay' && `₹${e.foodPerDay}/day`}
                          {e.foodMode === 'fixedPerWeek' && `₹${e.foodPerWeek}/week · max ${e.maxDaysPerWeek} days`}
                        </div>
                      </div>
                      <div className="flex gap-1">
                        <button type="button" onClick={() => {
                          setEditFoodEntry(e.effectiveFrom)
                          setEditFoodMode(e.foodMode)
                          setEditFoodBreakfast(String(e.foodBreakfast))
                          setEditFoodLunch(String(e.foodLunch))
                          setEditFoodPerDay(String(e.foodPerDay))
                          setEditFoodPerWeek(String(e.foodPerWeek))
                          setEditFoodMaxDays(String(e.maxDaysPerWeek))
                          setEditFoodDate(e.effectiveFrom)
                        }} className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground">
                          <Pencil className="size-3.5" />
                        </button>
                        <button type="button" onClick={() => setDelFoodEntry(e.effectiveFrom)}
                          className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive">
                          <Trash2 className="size-3.5" />
                        </button>
                      </div>
                    </div>
                  )
                )}
            </div>
          )}
        </div>
      )}

      <Field label="Notes">
        <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>

      <ConfirmDialog
        open={confirmDel}
        onOpenChange={setConfirmDel}
        title="Delete this worker?"
        description="Their attendance entries will remain but reference a missing worker. Consider marking inactive instead."
        onConfirm={async () => {
          await deleteWorker(id!)
          navigate('/workers', { replace: true })
        }}
      />

      <ConfirmDialog
        open={delEntry != null}
        onOpenChange={(o) => !o && setDelEntry(null)}
        title="Delete this wage rate?"
        description="Attendance dated within this rate's period will be recosted using the previous effective rate."
        onConfirm={() => delEntry && deleteWage(delEntry)}
      />

      <ConfirmDialog
        open={delFoodEntry != null}
        onOpenChange={(o) => !o && setDelFoodEntry(null)}
        title="Delete this food amount?"
        description="Food for attendance on and after this date will revert to the previous effective amount or the flat setting."
        onConfirm={async () => {
          if (delFoodEntry && existing) await removeWorkerFoodAmount(existing.id, delFoodEntry)
          setDelFoodEntry(null)
        }}
      />
    </FormScaffold>
  )
}
