import * as React from 'react'
import { httpsCallable } from 'firebase/functions'
import { useAccount } from '@/components/AuthGate'
import { Button } from '@/components/ui/button'
import { functions } from '@/lib/firebase'
import { formatDate } from '@/lib/dates'
import { toast } from '@/lib/toast'

type Submission = {
  id: string
  workerName: string
  buildingName: string
  floorName: string
  date: string
  blocks: number[]
  notes: string
}

export function AttendanceSubmissions() {
  const { accountId } = useAccount()
  const [rows, setRows] = React.useState<Submission[]>([])
  const [busy, setBusy] = React.useState(false)

  const refresh = React.useCallback(async () => {
    if (!functions) return
    setBusy(true)
    try {
      const list = httpsCallable<{ accountId: string }, { submissions: Submission[] }>(functions, 'listAttendanceSubmissions')
      const result = await list({ accountId })
      setRows(result.data.submissions)
    } catch (error) {
      toast.error((error as Error).message)
    } finally { setBusy(false) }
  }, [accountId])

  React.useEffect(() => { void refresh() }, [refresh])

  const review = async (submissionId: string, decision: 'approve' | 'reject') => {
    if (!functions) return
    setBusy(true)
    try {
      const call = httpsCallable(functions, 'reviewAttendanceSubmission')
      await call({ accountId, submissionId, decision })
      toast.success(decision === 'approve' ? 'Attendance approved.' : 'Submission rejected.')
      await refresh()
    } catch (error) {
      toast.error((error as Error).message)
    } finally { setBusy(false) }
  }

  return <section className="space-y-3 rounded-xl border border-border bg-card p-4">
    <div className="flex items-center justify-between"><div><h2 className="font-semibold">Attendance submissions</h2><p className="text-xs text-muted-foreground">Review pending worker and site attendance.</p></div><Button variant="outline" disabled={busy} onClick={() => void refresh()}>Refresh</Button></div>
    {rows.length === 0 && <p className="text-sm text-muted-foreground">No pending submissions.</p>}
    {rows.map((row) => <article key={row.id} className="space-y-2 border-t border-border pt-3 text-sm">
      <p className="font-medium">{row.workerName} · {row.buildingName}{row.floorName ? ` · ${row.floorName}` : ''}</p>
      <p>{formatDate(row.date)} · blocks {row.blocks.join(', ')}</p>
      {row.notes && <p className="text-muted-foreground">{row.notes}</p>}
      <div className="flex gap-2"><Button disabled={busy} onClick={() => void review(row.id, 'approve')}>Approve</Button><Button variant="outline" disabled={busy} onClick={() => void review(row.id, 'reject')}>Reject</Button></div>
    </article>)}
  </section>
}
