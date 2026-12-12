import * as React from 'react'
import { httpsCallable } from 'firebase/functions'
import { useAccount } from '@/components/AuthGate'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { functions } from '@/lib/firebase'
import { useBuildings, useOwners, useWorkers } from '@/lib/hooks'
import type { AccountRole, PermissionLevel, PermissionSection } from '@/lib/types'
import { toast } from '@/lib/toast'

const ROLE_SECTIONS: Record<Exclude<AccountRole, 'admin'>, { key: PermissionSection; label: string }[]> = {
  owner: [
    { key: 'theirBuildings', label: 'Their buildings' },
    { key: 'floorProgress', label: 'Floor progress' },
    { key: 'bills', label: 'Bills' },
    { key: 'receiptsOutstanding', label: 'Receipts outstanding' },
  ],
  worker: [
    { key: 'ownAttendance', label: 'Own attendance' },
    { key: 'ownWageFoodPayments', label: 'Own wage and food payments' },
    { key: 'ownWeeklyBalance', label: 'Own weekly balance' },
    { key: 'submitAttendance', label: 'Submit attendance' },
  ],
  staff: [
    { key: 'assignedBuildings', label: 'Assigned buildings' },
    { key: 'submitAttendanceForSite', label: 'Submit attendance for site' },
  ],
}

const levels: PermissionLevel[] = ['none', 'view', 'edit']

export function UsersAccess() {
  const { accountId } = useAccount()
  const owners = useOwners()
  const workers = useWorkers()
  const buildings = useBuildings()
  const [members, setMembers] = React.useState<Record<string, unknown>[]>([])
  const [phone, setPhone] = React.useState('')
  const [role, setRole] = React.useState<Exclude<AccountRole, 'admin'>>('worker')
  const [linkedEntityId, setLinkedEntityId] = React.useState('')
  const [assignedBuildingIds, setAssignedBuildingIds] = React.useState<string[]>([])
  const [permissions, setPermissions] = React.useState<Partial<Record<PermissionSection, PermissionLevel>>>({})
  const [selectedPhone, setSelectedPhone] = React.useState('')
  const [busy, setBusy] = React.useState(false)

  const refresh = React.useCallback(async () => {
    if (!functions) return
    const listAccess = httpsCallable<{ accountId: string }, { users: Record<string, unknown>[] }>(functions, 'listPhoneAccess')
    const result = await listAccess({ accountId })
    setMembers(result.data.users)
  }, [accountId])

  React.useEffect(() => { void refresh() }, [refresh])

  const save = async (active: boolean) => {
    if (!functions) return
    if (selectedPhone && selectedPhone !== phone.trim()) {
      toast.error('Editing an access record cannot change its phone number. Cancel and add a new record instead.')
      return
    }
    setBusy(true)
    try {
      const setAccess = httpsCallable(functions, 'setPhoneAccess')
      await setAccess({ accountId, phone: phone.trim(), role, linkedEntityId: linkedEntityId || undefined, assignedBuildingIds, permissions, active })
      toast.success(active ? 'Phone access saved.' : 'Phone access revoked.')
      setPhone('')
      setLinkedEntityId('')
      setAssignedBuildingIds([])
      setPermissions({})
      setSelectedPhone('')
      await refresh()
    } catch (error) {
      toast.error((error as Error).message)
    } finally { setBusy(false) }
  }

  const selectMember = (member: Record<string, unknown>) => {
    setSelectedPhone(String(member.phone ?? ''))
    setPhone(String(member.phone ?? ''))
    setRole(member.role as Exclude<AccountRole, 'admin'>)
    setLinkedEntityId(String(member.linkedEntityId ?? ''))
    setAssignedBuildingIds(Array.isArray(member.assignedBuildingIds) ? member.assignedBuildingIds as string[] : [])
    setPermissions((member.permissions ?? {}) as Partial<Record<PermissionSection, PermissionLevel>>)
  }

  const revokeMember = async (member: Record<string, unknown>) => {
    if (!functions || typeof member.phone !== 'string') return
    setBusy(true)
    try {
      const setAccess = httpsCallable(functions, 'setPhoneAccess')
      await setAccess({ accountId, phone: member.phone, role: member.role, linkedEntityId: member.linkedEntityId || undefined, assignedBuildingIds: member.assignedBuildingIds ?? [], permissions: member.permissions ?? {}, active: false })
      toast.success(`Revoked ${member.phone}.`)
      if (selectedPhone === member.phone) {
        setSelectedPhone('')
        setPhone('')
      }
      await refresh()
    } catch (error) {
      toast.error((error as Error).message)
    } finally { setBusy(false) }
  }

  const entityOptions = role === 'owner'
    ? owners.map((row) => ({ id: row.id, name: row.name }))
    : role === 'worker'
      ? workers.map((row) => ({ id: row.id, name: row.name }))
      : []

  const changeRole = (next: Exclude<AccountRole, 'admin'>) => {
    setRole(next)
    setLinkedEntityId('')
    setAssignedBuildingIds([])
    setPermissions({})
  }

  return <section className="space-y-4 rounded-xl border border-border bg-card p-4">
    <div><h2 className="font-semibold">Users &amp; access</h2><p className="text-xs text-muted-foreground">Assign phone sign-in, site access, and section permissions. Select a record below to edit its existing access.</p></div>
    <label className="block text-sm">Phone number in E.164 format<Input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+919876543210" /></label>
    <label className="block text-sm">Role<select value={role} onChange={(event) => changeRole(event.target.value as Exclude<AccountRole, 'admin'>)} className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2"><option value="owner">Owner</option><option value="worker">Worker</option><option value="staff">Staff</option></select></label>
    {role !== 'staff' && <label className="block text-sm">Linked {role}<select value={linkedEntityId} onChange={(event) => setLinkedEntityId(event.target.value)} className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2"><option value="">Select {role}</option>{entityOptions.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}</select></label>}
    {role === 'staff' && <fieldset className="space-y-2"><legend className="text-sm font-medium">Assigned buildings</legend>{buildings.map((building) => <label key={building.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={assignedBuildingIds.includes(building.id)} onChange={(event) => setAssignedBuildingIds((current) => event.target.checked ? [...current, building.id] : current.filter((id) => id !== building.id))} />{building.location || 'Building'}</label>)}</fieldset>}
    <fieldset className="space-y-2"><legend className="text-sm font-medium">Section permissions</legend>{ROLE_SECTIONS[role].map(({ key, label }) => <label key={key} className="flex items-center justify-between gap-3 text-sm">{label}<select value={permissions[key] ?? 'none'} onChange={(event) => setPermissions((current) => ({ ...current, [key]: event.target.value as PermissionLevel }))} className="rounded-md border border-input bg-background px-2 py-1">{levels.map((level) => <option key={level} value={level}>{level}</option>)}</select></label>)}</fieldset>
    <div className="flex gap-2"><Button disabled={busy || !phone.trim() || (role !== 'staff' && !linkedEntityId)} onClick={() => void save(true)}>{busy ? 'Saving…' : selectedPhone ? 'Update access' : 'Save access'}</Button>{selectedPhone && <Button variant="outline" disabled={busy} onClick={() => { setSelectedPhone(''); setPhone(''); setLinkedEntityId(''); setAssignedBuildingIds([]); setPermissions({}) }}>Cancel edit</Button>}</div>
    <div className="space-y-2 border-t border-border pt-3"><h3 className="text-sm font-medium">Phone access records</h3>{members.map((member) => <div key={String(member.phone)} className="flex items-center justify-between gap-2 text-sm"><button type="button" className={`text-left underline-offset-2 hover:underline ${selectedPhone === member.phone ? 'font-semibold text-primary' : ''}`} onClick={() => selectMember(member)}>{String(member.phone)} · {String(member.role)}</button><div className="flex items-center gap-2"><span className={member.active === true ? 'text-green-600' : 'text-muted-foreground'}>{member.active === true ? 'Active' : 'Inactive'}</span>{member.active === true && <Button variant="outline" disabled={busy} onClick={() => void revokeMember(member)}>Revoke</Button>}</div></div>)}</div>
  </section>
}
