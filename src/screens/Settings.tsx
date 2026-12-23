import * as React from 'react'
import {
  Check,
  Clock,
  Database,
  DownloadCloud,
  Lock,
  Moon,
  Plus,
  Sun,
  Tags,
  UtensilsCrossed,
  X,
} from 'lucide-react'
import { PageHeader } from '@/components/PageHeader'
import { Field } from '@/components/Field'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { updateSettings, createOtherExpenseType, removeOtherExpenseType, removeFinanceSubcategoryValue, removeTransactionAlias } from '@/lib/repo'
import { useFinanceSubcategoryValues, useOtherExpenseTypes, useSettings, useTransactionAliases } from '@/lib/hooks'
import { derivePinHash } from '@/lib/crypto'
import { enrollBiometric, isBiometricAvailable } from '@/lib/biometric'
import {
  buildBackupEnvelope,
  exportDataBackup,
} from '@/lib/backup'
import { downloadStamp, saveToDownloads } from '@/lib/files'
import { applyTheme, type Theme } from '@/lib/theme'
import { toast } from '@/lib/toast'
import { paymentCategoryLabel } from '@/lib/constants'
import { CategoryMapping } from '@/screens/settings/CategoryMapping'
import { UsersAccess } from '@/screens/settings/UsersAccess'
import { AttendanceSubmissions } from '@/screens/settings/AttendanceSubmissions'
import { ServiceAvailability } from '@/screens/settings/ServiceAvailability'
import type { AppLockConfig, Settings as SettingsType, ShiftBlock } from '@/lib/types'

export function Settings() {
  const settingsRow = useSettings()
  const otherTypes = useOtherExpenseTypes()
  const financeValues = useFinanceSubcategoryValues()
  const transactionAliases = useTransactionAliases()

  const [shiftBlocks, setShiftBlocks] = React.useState<ShiftBlock[]>([])
  const [breakfast, setBreakfast] = React.useState('')
  const [lunch, setLunch] = React.useState('')
  const [perDay, setPerDay] = React.useState('')
  const [perWeek, setPerWeek] = React.useState('')
  const [maxDays, setMaxDays] = React.useState('')
  const [threshold, setThreshold] = React.useState('')
  const [weekStartsOn, setWeekStartsOn] = React.useState(1)
  const [saved, setSaved] = React.useState(false)
  const [newType, setNewType] = React.useState('')
  const [financeImportTag, setFinanceImportTag] = React.useState('construction')
  const loaded = React.useRef(false)

  React.useEffect(() => {
    if (settingsRow && !loaded.current) {
      loaded.current = true
      setShiftBlocks(settingsRow.shiftBlocks)
      setBreakfast(String(settingsRow.defaultFoodBreakfast))
      setLunch(String(settingsRow.defaultFoodLunch))
      setPerDay(String(settingsRow.defaultFoodPerDay))
      setPerWeek(String(settingsRow.defaultFoodPerWeek))
      setMaxDays(String(settingsRow.defaultMaxDaysPerWeek))
      setThreshold(String(settingsRow.collectAlertDays))
      setWeekStartsOn(settingsRow.weekStartsOn)
      setFinanceImportTag(settingsRow.financeImportTag ?? 'construction')
    }
  }, [settingsRow])

  async function save() {
    await updateSettings({
      shiftBlocks,
      defaultFoodBreakfast: Number(breakfast) || 0,
      defaultFoodLunch: Number(lunch) || 0,
      defaultFoodPerDay: Number(perDay) || 0,
      defaultFoodPerWeek: Number(perWeek) || 0,
      defaultMaxDaysPerWeek: Number(maxDays) || 10,
      collectAlertDays: Number(threshold) || 18,
      weekStartsOn,
      financeImportTag: financeImportTag.trim() || 'construction',
    })
    setSaved(true)
    setTimeout(() => setSaved(false), 1800)
  }

  function setBlock(i: number, key: 'from' | 'to', value: string) {
    setShiftBlocks((prev) => prev.map((b, idx) => (idx === i ? { ...b, [key]: value } : b)))
  }

  // Theme toggle applies immediately (independent of "Save settings") and
  // persists to account settings + the localStorage mirror via applyTheme().
  function onThemeChange(next: Theme) {
    applyTheme(next)
    void updateSettings({ theme: next })
  }

  if (!settingsRow) return <PageHeader title="Settings" back />

  return (
    <>
      <PageHeader title="Settings" back />
      <div className="space-y-5 p-4">
        <AttendanceSubmissions />
        <UsersAccess />
        <ServiceAvailability />
        <Section icon={Tags} title="Finance import" hint="Tag used to select transactions from imported files">
          <Field label="Import tag">
            <Input value={financeImportTag} onChange={(event) => setFinanceImportTag(event.target.value)} placeholder="construction" />
          </Field>
          <p className="text-xs text-muted-foreground">Import includes transactions whose tags contain this value, case-insensitively. Save settings to apply changes.</p>
        </Section>
        {/* Appearance — light / dark theme (applies instantly) */}
        <Section
          icon={(settingsRow.theme ?? 'dark') === 'dark' ? Moon : Sun}
          title="Appearance"
          hint="Light or dark theme"
        >
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
            {(
              [
                { v: 'light', l: 'Light', Icon: Sun },
                { v: 'dark', l: 'Dark', Icon: Moon },
              ] as const
            ).map((o) => {
              const active = (settingsRow.theme ?? 'dark') === o.v
              return (
                <button
                  key={o.v}
                  type="button"
                  onClick={() => onThemeChange(o.v)}
                  className={
                    'flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-sm font-medium transition ' +
                    (active ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground')
                  }
                >
                  <o.Icon className="size-4" />
                  {o.l}
                </button>
              )
            })}
          </div>
        </Section>

        {/* Shift blocks */}
        <Section icon={Clock} title="Shift blocks" hint="Each block is half a day">
          <div className="space-y-2">
            {shiftBlocks.map((b, i) => (
              <div key={b.index} className="flex items-center gap-2">
                <span className="w-16 text-sm font-medium text-muted-foreground">Block {b.index}</span>
                <Input type="time" value={b.from} onChange={(e) => setBlock(i, 'from', e.target.value)} />
                <span className="text-muted-foreground">–</span>
                <Input type="time" value={b.to} onChange={(e) => setBlock(i, 'to', e.target.value)} />
              </div>
            ))}
          </div>
        </Section>

        {/* Default food */}
        <Section icon={UtensilsCrossed} title="Default food amounts" hint="Applied to new workers">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Breakfast (blocks 1 & 2)">
              {(id) => <Input id={id} type="number" value={breakfast} onChange={(e) => setBreakfast(e.target.value)} />}
            </Field>
            <Field label="Lunch (blocks 2 & 3)">
              {(id) => <Input id={id} type="number" value={lunch} onChange={(e) => setLunch(e.target.value)} />}
            </Field>
            <Field label="Fixed / day">
              {(id) => <Input id={id} type="number" value={perDay} onChange={(e) => setPerDay(e.target.value)} />}
            </Field>
            <Field label="Fixed / week">
              {(id) => <Input id={id} type="number" value={perWeek} onChange={(e) => setPerWeek(e.target.value)} />}
            </Field>
            <Field label="Max days / week">
              {(id) => <Input id={id} type="number" value={maxDays} onChange={(e) => setMaxDays(e.target.value)} />}
            </Field>
          </div>
        </Section>

        {/* Alerts & week */}
        <Section title="Alerts & week">
          <Field label="Collect alert after (days)" hint="Done floors unpaid for longer show in “Go collect”">
            {(id) => <Input id={id} type="number" value={threshold} onChange={(e) => setThreshold(e.target.value)} />}
          </Field>
          <Field label="Week starts on" className="mt-3">
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
              {[
                { v: 1, l: 'Monday' },
                { v: 0, l: 'Sunday' },
              ].map((o) => (
                <button
                  key={o.v}
                  onClick={() => setWeekStartsOn(o.v)}
                  className={
                    'rounded-lg py-1.5 text-sm font-medium transition ' +
                    (weekStartsOn === o.v ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground')
                  }
                >
                  {o.l}
                </button>
              ))}
            </div>
          </Field>
        </Section>

        <Button onClick={save} size="lg" className="w-full">
          {saved ? (
            <>
              <Check className="size-4" /> Saved
            </>
          ) : (
            'Save settings'
          )}
        </Button>

        {/* Other expense types */}
        <Section title="Other expense types">
          <div className="flex flex-wrap gap-1.5">
            {otherTypes.map((t) => (
              <span
                key={t.id}
                className="flex items-center gap-1 rounded-full border border-border bg-card py-1 pl-3 pr-1 text-sm"
              >
                {t.name}
                <button
                  onClick={() => void removeOtherExpenseType(t.id)}
                  className="flex size-5 items-center justify-center rounded-full text-muted-foreground hover:bg-accent"
                  aria-label={`Remove ${t.name}`}
                >
                  <X className="size-3.5" />
                </button>
              </span>
            ))}
          </div>
          <div className="mt-2 flex gap-2">
            <Input value={newType} onChange={(e) => setNewType(e.target.value)} placeholder="Add type…" />
            <Button
              variant="secondary"
              onClick={async () => {
                if (newType.trim()) {
                  await createOtherExpenseType(newType.trim())
                  setNewType('')
                }
              }}
            >
              <Plus className="size-4" />
            </Button>
          </div>
        </Section>

        {/* Category mapping (txn sub-category name → our type) */}
        <Section icon={Tags} title="Category mapping" hint="How synced sub-categories map to our types">
          <CategoryMapping />
        </Section>

        <Section icon={Tags} title="Finance name matches" hint="Confirmed source subcategories and saved owner/worker aliases">
          {financeValues.length === 0 && transactionAliases.length === 0 ? <p className="text-sm text-muted-foreground">Confirmed names and aliases will appear here after reviewing imported transactions.</p> : <div className="space-y-2">
            {financeValues.map((value) => <div key={value.id} className="flex items-center gap-2 text-sm"><span className="flex-1 truncate">{value.constructionCategory} · {value.value}</span><Button variant="ghost" size="icon" onClick={() => void removeFinanceSubcategoryValue(value.id)} aria-label="Remove confirmed value"><X /></Button></div>)}
            {transactionAliases.map((alias) => <div key={alias.id} className="flex items-center gap-2 text-sm"><span className="flex-1 truncate">{alias.financeCategory} · {alias.financeSubcategory} → {paymentCategoryLabel(alias.targetType)}</span><Button variant="ghost" size="icon" onClick={() => void removeTransactionAlias(alias.id)} aria-label="Remove alias"><X /></Button></div>)}
          </div>}
        </Section>

        <AppLockSection lock={settingsRow.appLock} />
        <DataSection settings={settingsRow} />

        <p className="pt-2 text-center text-xs text-muted-foreground">
          Centering Manager · v{__APP_VERSION__} · account data syncs with Firebase
        </p>
      </div>
    </>
  )
}

function Section({
  icon: Icon,
  title,
  hint,
  children,
}: {
  icon?: React.ComponentType<{ className?: string }>
  title: string
  hint?: string
  children: React.ReactNode
}) {
  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-card">
      <div>
        <h2 className="flex items-center gap-1.5 font-semibold">
          {Icon && <Icon className="size-4 text-muted-foreground" />}
          {title}
        </h2>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  )
}

function AppLockSection({ lock }: { lock: AppLockConfig }) {
  const [pinDialog, setPinDialog] = React.useState(false)
  const [pin, setPin] = React.useState('')
  const [err, setErr] = React.useState('')
  const [bioAvailable, setBioAvailable] = React.useState(false)
  const [bioBusy, setBioBusy] = React.useState(false)

  React.useEffect(() => {
    void isBiometricAvailable().then(setBioAvailable)
  }, [])

  async function enable() {
    if (pin.length < 4) {
      setErr('Use at least 4 digits')
      return
    }
    const { hash, salt } = await derivePinHash(pin)
    await updateSettings({ appLock: { enabled: true, method: 'pin', pinHash: hash, salt } })
    sessionStorage.setItem('cwm-unlocked', '1')
    setPin('')
    setPinDialog(false)
  }

  async function disable() {
    await updateSettings({ appLock: { enabled: false } })
  }

  // Biometrics are layered ON TOP of the PIN, which stays as the fallback.
  async function toggleBiometric(on: boolean) {
    setErr('')
    if (on) {
      setBioBusy(true)
      const credId = await enrollBiometric()
      setBioBusy(false)
      if (!credId) {
        setErr('Could not enroll biometrics on this device.')
        return
      }
      await updateSettings({
        appLock: {
          ...lock,
          method: 'biometric',
          webauthnCredId: credId === 'native' ? undefined : credId,
        },
      })
    } else {
      await updateSettings({ appLock: { ...lock, method: 'pin' } })
    }
  }

  return (
    <Section icon={Lock} title="App lock" hint="Require a PIN — and optionally biometrics — to open the app">
      <label className="flex cursor-pointer items-center justify-between">
        <span className="text-sm font-medium">PIN lock</span>
        <Switch
          checked={lock.enabled}
          onCheckedChange={(c) => {
            if (c) setPinDialog(true)
            else void disable()
          }}
        />
      </label>

      {lock.enabled && bioAvailable && (
        <label className="flex cursor-pointer items-center justify-between">
          <span className="text-sm font-medium">
            Biometric unlock
            {bioBusy && <span className="ml-2 text-xs text-muted-foreground">enrolling…</span>}
          </span>
          <Switch
            checked={lock.method === 'biometric'}
            disabled={bioBusy}
            onCheckedChange={(c) => void toggleBiometric(c)}
          />
        </label>
      )}
      {err && <p className="text-xs font-medium text-destructive">{err}</p>}

      <Dialog open={pinDialog} onOpenChange={setPinDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Set a PIN</DialogTitle>
            <DialogDescription>4–6 digits. You’ll enter this each time you open the app.</DialogDescription>
          </DialogHeader>
          <Input
            type="password"
            inputMode="numeric"
            maxLength={6}
            value={pin}
            onChange={(e) => {
              setPin(e.target.value.replace(/\D/g, ''))
              setErr('')
            }}
            placeholder="••••"
            className="text-center text-2xl tracking-widest"
            autoFocus
          />
          {err && <p className="text-xs font-medium text-destructive">{err}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPinDialog(false)}>
              Cancel
            </Button>
            <Button onClick={enable}>Enable lock</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Section>
  )
}

function DataSection({ settings }: { settings: SettingsType }) {
  const [busy, setBusy] = React.useState(false)
  const encrypt = settings.encryptBackup ?? true

  async function exportData(passphrase?: string) {
    setBusy(true)
    try {
      const json = passphrase
        ? JSON.stringify(await buildBackupEnvelope(passphrase), null, 2)
        : await exportDataBackup()
      const result = await saveToDownloads(`centering-export-${downloadStamp()}.json`, json)
      toast.success(result.native ? `Saved to ${result.location}` : 'Export downloaded.')
    } catch (error) {
      toast.error((error as Error).message || 'Export failed.')
    } finally {
      setBusy(false)
    }
  }

  function startExport() {
    if (!encrypt) {
      void exportData()
      return
    }
    const passphrase = window.prompt('Choose an export passphrase (at least 8 characters).') ?? ''
    if (passphrase.length < 8) {
      toast.error('Passphrase must be at least 8 characters.')
      return
    }
    void exportData(passphrase)
  }

  return (
    <Section icon={Database} title="Data" hint="Export this account's data">
      <Button variant="outline" onClick={startExport} disabled={busy}>
        <DownloadCloud className="size-4" />
        {busy ? 'Exporting…' : 'Export account data'}
      </Button>
      <p className="mt-2 text-xs text-muted-foreground">
        Export includes only the signed-in account. Import and restore are not available yet.
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        The existing Drive backup is not accessed or changed. Future Drive file storage will use the drive.file scope.
      </p>
    </Section>
  )
}
