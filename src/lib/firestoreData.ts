import {
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  documentId,
  onSnapshot,
  query,
  orderBy,
  startAfter,
  setDoc,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type DocumentSnapshot,
  type QueryConstraint,
  type Unsubscribe,
} from 'firebase/firestore'
import { firestore } from './firebase'
import { getActiveAccountId, getActiveUid } from './accountContext'
import type { DomainCollection } from './firestoreTypes'

function store() {
  if (!firestore) throw new Error('Firebase is not configured. Set the required VITE_FIREBASE_* values.')
  return firestore
}
export async function listDomainPage<T>(name: DomainCollection, constraints: QueryConstraint[], pageSize: number, orderField = 'date', cursor?: DocumentSnapshot, tieBreakField?: string): Promise<{ rows: T[]; cursor?: DocumentSnapshot; hasMore: boolean }> {
  const snap = await getDocs(accountQuery(name, [...constraints, orderBy(orderField, 'desc'), ...(tieBreakField ? [orderBy(tieBreakField, 'desc')] : []), orderBy(documentId()), ...(cursor ? [startAfter(cursor)] : []), limit(pageSize + 1)]))
  const docs = snap.docs.slice(0, pageSize)
  return { rows: docs.map((d) => fromSnapshot<T>(d.id, d.data())), cursor: docs.at(-1), hasMore: snap.docs.length > pageSize }
}
export async function deleteDomainRecord(name: DomainCollection, id: string): Promise<void> {
  await updateDoc(accountDocument(name, id), { deletedAt: serverTimestamp(), deletedBy: getActiveUid(), updatedAt: serverTimestamp(), updatedBy: getActiveUid() })
}
const domainPath = (name: DomainCollection) => ['accounts', getActiveAccountId(), name] as const
const accountCollection = (name: DomainCollection) => collection(store(), ...domainPath(name))
const accountDocument = (name: DomainCollection, id: string) => doc(store(), ...domainPath(name), id)

function fromSnapshot<T>(id: string, value: DocumentData): T {
  const out = { ...value, id } as Record<string, unknown>
  for (const [key, field] of Object.entries(out)) {
    if (field && typeof field === 'object' && 'toMillis' in field && typeof (field as { toMillis?: unknown }).toMillis === 'function') out[key] = (field as { toMillis: () => number }).toMillis()
  }
  return out as T
}

export function accountQuery(name: DomainCollection, constraints: QueryConstraint[] = []) {
  return query(accountCollection(name), where('accountId', '==', getActiveAccountId()), where('deletedAt', '==', null), ...constraints)
}
export async function listDomain<T>(name: DomainCollection, constraints: QueryConstraint[] = []): Promise<T[]> {
  const snap = await getDocs(accountQuery(name, constraints))
  return snap.docs.map((d) => fromSnapshot<T>(d.id, d.data()))
}
export async function listDeletedFinanceTransactionIds(ids: string[]): Promise<Set<string>> {
  const uniqueIds = [...new Set(ids)]
  const deletedIds = new Set<string>()
  for (let offset = 0; offset < uniqueIds.length; offset += 30) {
    const snap = await getDocs(query(accountCollection('syncedTransactions'), where('accountId', '==', getActiveAccountId()), where(documentId(), 'in', uniqueIds.slice(offset, offset + 30))))
    for (const row of snap.docs) if (row.data().deletedAt != null) deletedIds.add(row.id)
  }
  return deletedIds
}
export async function getDomain<T>(name: DomainCollection, id: string): Promise<T | undefined> {
  const snap = await getDoc(accountDocument(name, id))
  if (!snap.exists() || snap.data().accountId !== getActiveAccountId() || snap.data().deletedAt != null) return undefined
  return fromSnapshot<T>(snap.id, snap.data())
}
export function watchDomain<T>(name: DomainCollection, onValue: (rows: T[]) => void, onError?: (error: Error) => void, constraints: QueryConstraint[] = []): Unsubscribe {
  return onSnapshot(accountQuery(name, constraints), (snap) => onValue(snap.docs.map((d) => fromSnapshot<T>(d.id, d.data()))), onError)
}
export function watchOne<T>(name: DomainCollection, id: string | undefined, onValue: (value: T | undefined) => void, onError?: (error: Error) => void): Unsubscribe {
  if (!id) { onValue(undefined); return () => undefined }
  return onSnapshot(accountDocument(name, id), (snap) => {
    if (!snap.exists() || snap.data().accountId !== getActiveAccountId() || snap.data().deletedAt != null) { onValue(undefined); return }
    onValue(fromSnapshot<T>(snap.id, snap.data()))
  }, onError)
}
function audit(create: boolean) {
  const uid = getActiveUid()
  return { accountId: getActiveAccountId(), ...(create ? { createdAt: serverTimestamp(), createdBy: uid, deletedAt: null, deletedBy: null } : {}), updatedAt: serverTimestamp(), updatedBy: uid }
}
function removeUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => item === undefined ? null : removeUndefined(item))
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, removeUndefined(item)]))
  }
  return value
}
function clean(data: object, deleteUndefined = false) {
  const { id: _id, accountId: _accountId, createdAt: _createdAt, createdBy: _createdBy, updatedAt: _updatedAt, updatedBy: _updatedBy, deletedAt: _deletedAt, deletedBy: _deletedBy, ...rest } = data as Record<string, unknown>
  return Object.fromEntries(Object.entries(rest).flatMap(([key, value]) => {
    if (value === undefined) return deleteUndefined ? [[key, deleteField()]] : []
    return [[key, removeUndefined(value)]]
  }))
}
export async function writeDomain(name: DomainCollection, id: string, data: object, options: { create?: boolean } = {}): Promise<void> {
  const ref = accountDocument(name, id)
  if (options.create) await setDoc(ref, { ...clean(data), id, ...audit(true) })
  else await updateDoc(ref, { ...clean(data, true), ...audit(false) })
}
export async function writeDomainBatch(
  creates: { collection: DomainCollection; id: string; data: object }[],
  updates: { collection: DomainCollection; id: string; data: object }[] = [],
  deletes: { collection: DomainCollection; id: string; attendance?: { workerId: string; date: string; blocks: number[] } }[] = [],
): Promise<void> {
  const batch = writeBatch(store())
  for (const row of creates) batch.set(accountDocument(row.collection, row.id), { ...clean(row.data), id: row.id, ...audit(true) })
  for (const row of updates) batch.update(accountDocument(row.collection, row.id), { ...clean(row.data, true), ...audit(false) })
  for (const row of deletes) {
    batch.update(accountDocument(row.collection, row.id), { deletedAt: serverTimestamp(), deletedBy: getActiveUid(), updatedAt: serverTimestamp(), updatedBy: getActiveUid() })
    if (row.collection === 'attendance' && row.attendance) {
      const accountId = getActiveAccountId()
      for (const block of row.attendance.blocks) {
        batch.delete(doc(store(), 'attendanceBlocks', `${accountId}_${row.attendance.workerId}_${row.attendance.date}_${block}`))
      }
    }
  }
  await batch.commit()
}
export async function softDeleteDomain(name: DomainCollection, id: string): Promise<void> {
  const uid = getActiveUid()
  await updateDoc(accountDocument(name, id), { deletedAt: serverTimestamp(), deletedBy: uid, updatedAt: serverTimestamp(), updatedBy: uid })
}
export async function writeAttendanceWithBlocks(
  id: string,
  data: object,
  blocks: number[],
  oldAttendance?: { workerId: string; date: string; blocks: number[] },
): Promise<void> {
  const accountId = getActiveAccountId(), uid = getActiveUid(), row = data as Record<string, unknown>
  const workerId = String(row.workerId ?? ''), date = String(row.date ?? ''), batch = writeBatch(store())
  const oldWorkerId = oldAttendance?.workerId ?? workerId
  const oldDate = oldAttendance?.date ?? date
  for (const block of oldAttendance?.blocks ?? []) {
    if (oldWorkerId !== workerId || oldDate !== date || !blocks.includes(block)) {
      batch.delete(doc(store(), 'attendanceBlocks', `${accountId}_${oldWorkerId}_${oldDate}_${block}`))
    }
  }
  for (const block of blocks) {
    if (oldWorkerId === workerId && oldDate === date && oldAttendance?.blocks.includes(block)) continue
    batch.set(doc(store(), 'attendanceBlocks', `${accountId}_${workerId}_${date}_${block}`), { accountId, workerId, date, block, attendanceId: id, createdBy: uid, createdAt: serverTimestamp() })
  }
  const ref = accountDocument('attendance', id)
  const attendanceData = {
    ...clean(row, !!oldAttendance),
    id,
    accountId,
    ...(!oldAttendance ? { createdAt: serverTimestamp(), createdBy: uid, deletedAt: null, deletedBy: null } : {}),
    updatedAt: serverTimestamp(),
    updatedBy: uid,
  }
  if (oldAttendance) batch.update(ref, attendanceData)
  else batch.set(ref, attendanceData)
  await batch.commit()
}
export async function softDeleteAttendanceWithBlocks(id: string, workerId: string, date: string, blocks: number[]): Promise<void> {
  const accountId = getActiveAccountId(), uid = getActiveUid(), batch = writeBatch(store())
  for (const block of blocks) batch.delete(doc(store(), 'attendanceBlocks', `${accountId}_${workerId}_${date}_${block}`))
  batch.update(accountDocument('attendance', id), { deletedAt: serverTimestamp(), deletedBy: uid, updatedAt: serverTimestamp(), updatedBy: uid })
  await batch.commit()
}
const settingsRef = () => doc(store(), 'accounts', getActiveAccountId(), 'settings', 'app')
export async function getAccountSettings<T>(): Promise<T | undefined> {
  const snap = await getDoc(settingsRef())
  return snap.exists() ? fromSnapshot<T>('app', snap.data()) : undefined
}
export const getSettings = getAccountSettings
export function watchSettings<T>(onValue: (settings: T | undefined) => void, onError?: (error: Error) => void): Unsubscribe {
  return onSnapshot(settingsRef(), (snap) => onValue(snap.exists() ? fromSnapshot<T>('app', snap.data()) : undefined), onError)
}
export async function saveSettings<T extends object>(settings: T): Promise<void> {
  const uid = getActiveUid(), ref = settingsRef(), current = await getDoc(ref)
  await setDoc(ref, { ...clean(settings, true), id: 'app', accountId: getActiveAccountId(), createdAt: current.exists() ? current.data().createdAt : serverTimestamp(), createdBy: current.exists() ? current.data().createdBy : uid, updatedAt: serverTimestamp(), updatedBy: uid, deletedAt: null, deletedBy: null }, { merge: true })
}
