import * as React from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { CheckCircle2, FileUp, Lock, ShieldCheck, TriangleAlert } from 'lucide-react'
import { PageHeader } from '@/components/PageHeader'
import { useAccount } from '@/components/AuthGate'
import { Field } from '@/components/Field'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { decryptAndSync, type SyncResult } from '@/lib/sync'
import { cn } from '@/lib/utils'
import { useSettings } from '@/lib/hooks'
import { describeSyncError } from '@/lib/syncError'

export function SyncScreen() {
  const account = useAccount()
  const canSync = account.member.active && account.member.role === 'admin'
  const settings = useSettings()
  const [file, setFile] = React.useState<File>()
  const [pass, setPass] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [result, setResult] = React.useState<SyncResult>()
  const [error, setError] = React.useState('')
  const [diagnostic, setDiagnostic] = React.useState<{ code?: string; stage?: string; message: string }>()
  const inputRef = React.useRef<HTMLInputElement>(null)
  const navigate = useNavigate()

  async function run() {
    if (!file || !canSync || busy) return
    setBusy(true)
    setError('')
    setDiagnostic(undefined)
    setResult(undefined)
    try {
      const text = await file.text().catch(() => { throw new Error('Could not read the selected backup file. Choose it again and retry.') })
      setResult(await decryptAndSync(text, pass, account))
    } catch (e) {
      const details = describeSyncError(e)
      setError(details.userMessage)
      setDiagnostic({ code: details.code, stage: details.stage, message: details.message })
      console.error('[sync] request failed', { stage: details.stage ?? 'preflight-or-file', code: details.code ?? 'unknown', message: details.message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto min-h-dvh w-full max-w-md bg-background">
      <PageHeader title="Sync transactions" subtitle="Read from your transaction app" back />
      <div className="space-y-4 p-4">
        <div className="flex gap-2.5 rounded-xl border border-border bg-accent/40 p-3 text-sm text-muted-foreground">
          <ShieldCheck className="size-5 shrink-0 text-primary" />
          <p>
            Pick your transaction app’s backup. If it’s encrypted, enter the passphrase (leave blank
            for plain JSON). It’s read
            <span className="font-medium text-foreground"> on this device only</span>; just the
            <span className="font-medium text-foreground"> {settings.financeImportTag ?? 'construction'}</span>-tagged transactions are saved here.
          </p>
        </div>

        <Field label="Backup file">
          <input
            ref={inputRef}
            type="file"
            accept=".json,application/json,text/plain"
            className="hidden"
            onChange={(e) => {
              setFile(e.target.files?.[0])
              setResult(undefined)
              setError('')
            }}
          />
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className={cn(
              'flex w-full items-center gap-3 rounded-lg border border-dashed border-input bg-card px-3 py-3 text-left transition hover:bg-accent',
              file && 'border-solid border-primary/40',
            )}
          >
            <FileUp className="size-5 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-sm">
              {file ? file.name : 'Choose backup .json'}
            </span>
          </button>
        </Field>

        <Field label="Passphrase" hint="Leave blank for an unencrypted (plain JSON) backup">
          {(fid) => (
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id={fid}
                type="password"
                value={pass}
                onChange={(e) => setPass(e.target.value)}
                placeholder="Backup passphrase (optional)"
                className="pl-9"
                autoComplete="off"
              />
            </div>
          )}
        </Field>

        {error && (
          <div className="flex items-start gap-2 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
            <TriangleAlert className="size-5 shrink-0" />
            <div><p>{error}</p>{diagnostic && <details className="mt-2 text-xs"><summary>Sync diagnostic: {diagnostic.stage ? `${diagnostic.stage} · ` : ''}${diagnostic.code ?? 'no Firebase code'}</summary><pre className="mt-1 whitespace-pre-wrap break-words">{diagnostic.message}</pre></details>}</div>
          </div>
        )}

        <Button onClick={run} size="lg" className="w-full" disabled={busy || !canSync || !file}>
          {busy ? 'Syncing…' : 'Sync now'}
        </Button>

        {result && (
          <div className="space-y-3 rounded-xl border border-success/30 bg-success/5 p-4">
            <div className="flex items-center gap-2 font-semibold text-success">
              <CheckCircle2 className="size-5" />
              Sync complete
            </div>
            <div className="grid grid-cols-4 gap-2 text-center">
              <div>
                <p className="tabular text-2xl font-bold">{result.added}</p>
                <p className="text-xs text-muted-foreground">new</p>
              </div>
              <div>
                <p className="tabular text-2xl font-bold">{result.flagged}</p>
                <p className="text-xs text-muted-foreground">re-flagged</p>
              </div>
              <div>
                <p className="tabular text-2xl font-bold">{result.carried}</p>
                <p className="text-xs text-muted-foreground">carried</p>
              </div>
              <div>
                <p className="tabular text-2xl font-bold">{result.totalTagged}</p>
                <p className="text-xs text-muted-foreground">tagged total</p>
              </div>
            </div>
            {result.unmatched.length > 0 && (
              <p className="rounded-lg bg-amber-500/10 p-2.5 text-xs text-amber-700 dark:text-amber-300">
                Auto-mapped new category {result.unmatched.length === 1 ? 'name' : 'names'}:{' '}
                <span className="font-medium">{result.unmatched.join(', ')}</span>. Fix any in{' '}
                <Link to="/settings" className="underline">
                  Settings → Category mapping
                </Link>
                .
              </p>
            )}
            <Button asChild className="w-full" variant="secondary">
              <Link to="/payments">Go to review queue</Link>
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
