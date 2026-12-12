import * as React from 'react'
import { httpsCallable } from 'firebase/functions'
import { useAccount } from '@/components/AuthGate'
import { Button } from '@/components/ui/button'
import { functions } from '@/lib/firebase'
import { toast } from '@/lib/toast'

export function ServiceAvailability() {
  const { accountId, member } = useAccount()
  const [enabled, setEnabled] = React.useState(true)
  const [busy, setBusy] = React.useState(true)

  const refresh = React.useCallback(async () => {
    if (!functions || member.role !== 'admin') return
    setBusy(true)
    try {
      const getAvailability = httpsCallable<{ accountId: string }, { enabled: boolean }>(functions, 'getAccountServiceAvailability')
      const result = await getAvailability({ accountId })
      setEnabled(result.data.enabled)
    } catch (error) {
      toast.error((error as Error).message)
    } finally { setBusy(false) }
  }, [accountId, member.role])

  React.useEffect(() => { void refresh() }, [refresh])

  if (member.role !== 'admin') return null

  const setAvailability = async (next: boolean) => {
    if (!functions) return
    setBusy(true)
    try {
      const updateAvailability = httpsCallable(functions, 'setAccountServiceAvailability')
      await updateAvailability({ accountId, enabled: next })
      setEnabled(next)
      toast.success(next ? 'Account service resumed.' : 'Account service paused.')
    } catch (error) {
      toast.error((error as Error).message)
    } finally { setBusy(false) }
  }

  return <section className="space-y-3 rounded-xl border border-border bg-card p-4">
    <div><h2 className="font-semibold">Account service</h2><p className="text-sm text-muted-foreground">Pause or resume access to this account. Pausing blocks member reads, writes, and account callables.</p></div>
    <p className={`text-sm font-medium ${enabled ? 'text-green-600' : 'text-destructive'}`}>{busy ? 'Checking…' : enabled ? 'Service enabled' : 'Service paused'}</p>
    <Button variant={enabled ? 'outline' : 'default'} disabled={busy} onClick={() => void setAvailability(!enabled)}>{busy ? 'Please wait…' : enabled ? 'Pause account service' : 'Resume account service'}</Button>
  </section>
}
