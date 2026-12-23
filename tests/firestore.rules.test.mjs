import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, before, describe, it } from 'node:test'
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing'
import { collection, doc, getDoc, getDocs, serverTimestamp, setDoc, updateDoc, writeBatch } from 'firebase/firestore'

const projectId = 'cwm-rules-test'
let testEnv

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId,
    firestore: {
      host: '127.0.0.1',
      port: 8080,
      rules: await readFile(new URL('../firestore.rules', import.meta.url), 'utf8'),
    },
  })
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore()
    await setDoc(doc(db, 'accounts/acct-a'), { ownerUid: 'admin-a', status: 'active' })
    await setDoc(doc(db, 'accounts/acct-b'), { ownerUid: 'admin-b', status: 'active' })
    await setDoc(doc(db, 'accounts/acct-paused'), { ownerUid: 'admin-paused', status: 'active', serviceEnabled: false })
    await setDoc(doc(db, 'accountMembers/acct-a_admin-a'), { accountId: 'acct-a', uid: 'admin-a', role: 'admin', active: true })
    await setDoc(doc(db, 'accountMembers/acct-a_worker-a'), { accountId: 'acct-a', uid: 'worker-a', role: 'worker', active: true })
    await setDoc(doc(db, 'accountMembers/acct-b_admin-b'), { accountId: 'acct-b', uid: 'admin-b', role: 'admin', active: true })
    await setDoc(doc(db, 'accountMembers/acct-paused_admin-paused'), { accountId: 'acct-paused', uid: 'admin-paused', role: 'admin', active: true })
    await setDoc(doc(db, 'accountMembers/acct-paused_worker-paused'), { accountId: 'acct-paused', uid: 'worker-paused', role: 'worker', active: true })
    await setDoc(doc(db, 'accounts/acct-a/buildings/building-a'), { accountId: 'acct-a', location: 'A' })
    await setDoc(doc(db, 'accounts/acct-b/buildings/building-b'), { accountId: 'acct-b', location: 'B' })
    await setDoc(doc(db, 'accounts/acct-paused/buildings/building-paused'), { accountId: 'acct-paused', location: 'Paused' })
    await setDoc(doc(db, 'accounts/acct-a/attendanceSubmissions/pending-a'), { accountId: 'acct-a', status: 'pending' })
    await setDoc(doc(db, 'attendanceBlocks/acct-a_worker-a_2026-01-01_1'), { accountId: 'acct-a', workerId: 'worker-a', date: '2026-01-01', block: 1 })
    await setDoc(doc(db, 'phoneIndex/%2B10000000000'), { accountId: 'acct-a', active: true })
  })

  it('blocks reads while the account service is paused but keeps membership available for recovery', async () => {
    const adminDb = testEnv.authenticatedContext('admin-paused').firestore()
    const workerDb = testEnv.authenticatedContext('worker-paused').firestore()
    await assertFails(getDoc(doc(adminDb, 'accounts/acct-paused')))
    await assertFails(getDoc(doc(adminDb, 'accounts/acct-paused/buildings/building-paused')))
    await assertSucceeds(getDoc(doc(adminDb, 'accountMembers/acct-paused_admin-paused')))
    await assertSucceeds(getDoc(doc(workerDb, 'accountMembers/acct-paused_worker-paused')))
    await assertFails(getDoc(doc(workerDb, 'accounts/acct-paused')))
  })
})

after(async () => {
  await testEnv?.cleanup()
})

describe('Firestore tenant and role boundaries', () => {
  it('allows audited admin import batches and rejects non-admin, cross-account, and tombstone overwrites', async () => {
    function importBatch(uid, accountId) {
      const db = testEnv.authenticatedContext(uid).firestore()
      const batch = writeBatch(db)
      for (const id of ['import-first', 'import-second']) {
        batch.set(doc(db, `accounts/${accountId}/syncedTransactions/${id}`), {
          accountId, createdBy: uid, updatedBy: uid, createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
          deletedAt: null, deletedBy: null, amount: 100,
        })
      }
      return batch.commit()
    }
    await assertSucceeds(importBatch('admin-a', 'acct-a'))
    const db = testEnv.authenticatedContext('admin-a').firestore()
    for (const name of ['settings', 'categoryMap', 'transactionAliases', 'buildings', 'owners', 'workers', 'molds', 'attendance', 'syncedTransactions']) {
      await assertSucceeds(getDocs(collection(db, `accounts/acct-a/${name}`)))
    }
    const ref = doc(db, 'accounts/acct-a/syncedTransactions/import-first')
    await assertSucceeds(updateDoc(ref, { amount: 200, updatedBy: 'admin-a', updatedAt: serverTimestamp() }))
    await assertSucceeds(updateDoc(ref, { deletedAt: serverTimestamp(), deletedBy: 'admin-a', updatedBy: 'admin-a', updatedAt: serverTimestamp() }))
    await assertFails(importBatch('admin-a', 'acct-a'))
    await assertFails(importBatch('worker-a', 'acct-a'))
    await assertFails(importBatch('admin-a', 'acct-b'))
  })

  it('allows an active admin to read only its account and records', async () => {
    const db = testEnv.authenticatedContext('admin-a').firestore()
    await assertSucceeds(getDoc(doc(db, 'accounts/acct-a')))
    await assertSucceeds(getDoc(doc(db, 'accounts/acct-a/buildings/building-a')))
    await assertFails(getDoc(doc(db, 'accounts/acct-b')))
    await assertFails(getDoc(doc(db, 'accounts/acct-b/buildings/building-b')))
    await assertSucceeds(setDoc(doc(db, 'accounts/acct-a/financeSubcategoryValues/value-1'), { accountId: 'acct-a', createdBy: 'admin-a', updatedBy: 'admin-a', createdAt: serverTimestamp(), updatedAt: serverTimestamp(), deletedAt: null, constructionCategory: 'Material', value: 'Plywood' }))
    await assertSucceeds(setDoc(doc(db, 'accounts/acct-a/transactionAliases/alias-1'), { accountId: 'acct-a', createdBy: 'admin-a', updatedBy: 'admin-a', createdAt: serverTimestamp(), updatedAt: serverTimestamp(), deletedAt: null, financeCategory: 'Owner Receipts', financeSubcategory: 'Subba Reddy', constructionCategory: 'OwnerReceipt', targetType: 'owner', targetId: 'owner-1' }))
    await assertFails(setDoc(doc(db, 'accounts/acct-b/transactionAliases/alias-cross-tenant'), { accountId: 'acct-b' }))
  })

  it('allows a member to read their membership but denies raw tenant records', async () => {
    const db = testEnv.authenticatedContext('worker-a').firestore()
    await assertSucceeds(getDoc(doc(db, 'accountMembers/acct-a_worker-a')))
    await assertSucceeds(getDoc(doc(db, 'accounts/acct-a')))
    await assertFails(getDoc(doc(db, 'accounts/acct-a/buildings/building-a')))
    await assertFails(getDocs(collection(db, 'accounts/acct-a/buildings')))
  })

  it('denies submissions to clients but keeps marker reads admin-only', async () => {
    const adminDb = testEnv.authenticatedContext('admin-a').firestore()
    const workerDb = testEnv.authenticatedContext('worker-a').firestore()
    await assertFails(getDoc(doc(adminDb, 'accounts/acct-a/attendanceSubmissions/pending-a')))
    await assertFails(setDoc(doc(adminDb, 'accounts/acct-a/attendanceSubmissions/bypass'), { accountId: 'acct-a' }))
    await assertFails(getDoc(doc(workerDb, 'accounts/acct-a/attendanceSubmissions/pending-a')))
    await assertSucceeds(getDoc(doc(adminDb, 'attendanceBlocks/acct-a_worker-a_2026-01-01_1')))
    await assertFails(getDoc(doc(workerDb, 'attendanceBlocks/acct-a_worker-a_2026-01-01_1')))
  })

  it('denies client writes to membership, account data, phone index, and unknown paths', async () => {
    const db = testEnv.authenticatedContext('admin-a').firestore()
    await assertFails(setDoc(doc(db, 'accountMembers/acct-a_worker-a'), { active: false }))
    await assertFails(setDoc(doc(db, 'phoneIndex/%2B10000000000'), { active: false }))
    await assertFails(setDoc(doc(db, 'accounts/acct-a/unknown/new'), { accountId: 'acct-a' }))
    await assertFails(getDoc(doc(db, 'accounts/acct-a/attendanceSubmissions/pending-a')))
    await assertFails(getDoc(doc(db, 'unknown/path')))
  })

  it('denies unauthenticated and cross-tenant access', async () => {
    const db = testEnv.unauthenticatedContext().firestore()
    await assertFails(getDoc(doc(db, 'accounts/acct-a')))
    await assertFails(getDoc(doc(db, 'accounts/acct-b/buildings/building-b')))
  })
})
