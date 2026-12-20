import { createHash, randomUUID } from 'node:crypto'
import { getAuth } from 'firebase-admin/auth'
import { initializeApp } from 'firebase-admin/app'
import { FieldPath, FieldValue, getFirestore, type DocumentReference, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { onDocumentWritten } from 'firebase-functions/v2/firestore'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { setGlobalOptions } from 'firebase-functions/v2'
import { requirePermission, requireRole, type Level, type Role, type Section } from './authz.js'
import { buildPortal } from './portal.js'

initializeApp()
setGlobalOptions({ region: 'asia-south1', maxInstances: 10 })
const db = getFirestore()
const defaultShiftBlocks = [
  { index: 1, from: '06:00', to: '09:00' },
  { index: 2, from: '09:30', to: '13:00' },
  { index: 3, from: '14:00', to: '18:00' },
]
const roleSections: Record<'owner' | 'worker' | 'staff', Section[]> = {
  owner: ['theirBuildings', 'floorProgress', 'bills', 'receiptsOutstanding'],
  worker: ['ownAttendance', 'ownWageFoodPayments', 'ownWeeklyBalance', 'submitAttendance'],
  staff: ['assignedBuildings', 'submitAttendanceForSite'],
}

async function readAllPages(query: Query): Promise<QueryDocumentSnapshot[]> {
  const rows: QueryDocumentSnapshot[] = []
  let cursor: QueryDocumentSnapshot | undefined
  while (true) {
    let page = query.orderBy(FieldPath.documentId()).limit(500)
    if (cursor) page = page.startAfter(cursor)
    const snapshot = await page.get()
    rows.push(...snapshot.docs)
    if (snapshot.size < 500) return rows
    cursor = snapshot.docs[snapshot.docs.length - 1]
  }
}
const seedExpenseTypes = ['FinanceCost', 'Theft']
const permissionSections: Section[] = [
  'ownAttendance', 'ownWageFoodPayments', 'ownWeeklyBalance', 'submitAttendance',
  'theirBuildings', 'floorProgress', 'bills', 'receiptsOutstanding',
  'assignedBuildings', 'submitAttendanceForSite',
]

function normalizedPhone(value: unknown): string {
  if (typeof value !== 'string') throw new HttpsError('invalid-argument', 'A phone number in E.164 format is required.')
  const phone = value.trim()
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw new HttpsError('invalid-argument', 'Use a valid E.164 phone number, such as +919876543210.')
  return phone
}

function validatedPermissions(value: unknown): Partial<Record<Section, Level>> {
  if (value == null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) throw new HttpsError('invalid-argument', 'Permissions must be an object.')
  const permissions = value as Record<string, unknown>
  for (const [section, level] of Object.entries(permissions)) {
    if (!permissionSections.includes(section as Section) || !['none', 'view', 'edit'].includes(String(level))) {
      throw new HttpsError('invalid-argument', 'Permission sections or levels are invalid.')
    }
  }
  return permissions as Partial<Record<Section, Level>>
}

export const provisionAdminAccount = onCall({ enforceAppCheck: true }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign-in is required.')
  if (request.auth.token.firebase?.sign_in_provider !== 'google.com' && !(request.auth.token.firebase?.sign_in_provider === 'custom' && request.auth.token.nativeAuthProvider === 'google.com')) {
    throw new HttpsError('permission-denied', 'Admin accounts must be created with Google sign-in.')
  }
  const uid = request.auth.uid
  const displayName = typeof request.data?.displayName === 'string'
    ? request.data.displayName.trim().slice(0, 120)
    : 'My account'
  if (!displayName) throw new HttpsError('invalid-argument', 'A display name is required.')

  const indexRef = db.doc(`adminAccountIndex/${uid}`)
  const accountId = await db.runTransaction(async (transaction) => {
    const [existing, memberships] = await Promise.all([
      transaction.get(indexRef),
      transaction.get(db.collection('accountMembers').where('uid', '==', uid).where('active', '==', true)),
    ])
    if (existing.exists) return String(existing.get('accountId'))
    if (!memberships.empty) {
      throw new HttpsError('failed-precondition', 'This Google account already has an active account membership.')
    }

    const id = randomUUID()
    const now = FieldValue.serverTimestamp()
    transaction.create(db.doc(`accounts/${id}`), {
      ownerUid: uid,
      displayName,
      status: 'active',
      serviceEnabled: true,
      createdAt: now,
      updatedAt: now,
    })
    transaction.create(indexRef, { accountId: id, uid, createdAt: now })
    transaction.create(db.doc(`accountMembers/${id}_${uid}`), {
      accountId: id,
      uid,
      role: 'admin',
      active: true,
      permissions: {},
      createdAt: now,
      updatedAt: now,
    })
    transaction.create(db.doc(`accounts/${id}/settings/app`), {
      id: 'app',
      accountId: id,
      shiftBlocks: defaultShiftBlocks,
      defaultFoodBreakfast: 50,
      defaultFoodLunch: 100,
      defaultFoodPerDay: 150,
      defaultFoodPerWeek: 1000,
      defaultMaxDaysPerWeek: 10,
      collectAlertDays: 18,
      weekStartsOn: 1,
      encryptBackup: true,
      theme: 'dark',
      appLock: { enabled: false },
      createdAt: now,
      createdBy: uid,
      updatedAt: now,
      updatedBy: uid,
      deletedAt: null,
      deletedBy: null,
    })
    for (const name of seedExpenseTypes) {
      const expenseId = randomUUID()
      transaction.create(db.doc(`accounts/${id}/otherExpenseTypes/${expenseId}`), {
        id: expenseId,
        accountId: id,
        name,
        createdAt: now,
        createdBy: uid,
        updatedAt: now,
        updatedBy: uid,
        deletedAt: null,
        deletedBy: null,
      })
    }
    return id
  })
  return { accountId }
})

export const exchangeNativeAuthToken = onCall({ enforceAppCheck: true }, async (request) => {
  const { identityToken } = request.data ?? {}
  if (typeof identityToken !== 'string' || identityToken.length < 100) throw new HttpsError('invalid-argument', 'A valid native Firebase ID token is required.')
  let decoded
  try {
    decoded = await getAuth().verifyIdToken(identityToken, true)
  } catch {
    throw new HttpsError('unauthenticated', 'The native Firebase ID token is invalid or expired.')
  }
  if (!['google.com', 'phone'].includes(String(decoded.firebase?.sign_in_provider))) throw new HttpsError('permission-denied', 'Only native Google and phone sign-in are supported.')
  const token = await getAuth().createCustomToken(decoded.uid, {
    nativeAuthProvider: decoded.firebase.sign_in_provider,
    ...(decoded.firebase.sign_in_provider === 'phone' && typeof decoded.phone_number === 'string' ? { nativePhoneNumber: decoded.phone_number } : {}),
  })
  return { token }
})

export const transferAccountOwnership = onCall({ enforceAppCheck: true }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign-in is required.')
  const { accountId, newOwnerUid } = request.data ?? {}
  if (typeof accountId !== 'string' || accountId.includes('/') || typeof newOwnerUid !== 'string' || !newOwnerUid.trim()) {
    throw new HttpsError('invalid-argument', 'Account and new owner are required.')
  }
  if (accountId.includes('\\') || newOwnerUid.includes('/') || newOwnerUid.includes('\\')) throw new HttpsError('invalid-argument', 'Invalid account or owner id.')
  if (newOwnerUid === request.auth.uid) throw new HttpsError('invalid-argument', 'Choose a different owner.')
  const targetUser = await getAuth().getUser(newOwnerUid)
  if (!targetUser.providerData.some((provider) => provider.providerId === 'google.com')) {
    throw new HttpsError('failed-precondition', 'The new owner must have signed in with Google.')
  }
  if (targetUser.disabled) throw new HttpsError('failed-precondition', 'The new owner account is disabled.')

  const accountRef = db.doc(`accounts/${accountId}`)
  const oldMemberRef = db.doc(`accountMembers/${accountId}_${request.auth.uid}`)
  const newMemberRef = db.doc(`accountMembers/${accountId}_${newOwnerUid}`)
  const oldIndexRef = db.doc(`adminAccountIndex/${request.auth.uid}`)
  const newIndexRef = db.doc(`adminAccountIndex/${newOwnerUid}`)

  await db.runTransaction(async (transaction) => {
    const [accountSnap, oldMemberSnap, oldIndexSnap, newIndexSnap, newMemberSnap, activeMemberships] = await Promise.all([
      transaction.get(accountRef),
      transaction.get(oldMemberRef),
      transaction.get(oldIndexRef),
      transaction.get(newIndexRef),
      transaction.get(newMemberRef),
      transaction.get(db.collection('accountMembers').where('uid', '==', newOwnerUid).where('active', '==', true)),
    ])
    if (!accountSnap.exists || accountSnap.get('ownerUid') !== request.auth!.uid) {
      throw new HttpsError('permission-denied', 'Only the current account owner can transfer ownership.')
    }
    if (!oldMemberSnap.exists || oldMemberSnap.get('active') !== true || oldMemberSnap.get('role') !== 'admin') {
      throw new HttpsError('permission-denied', 'Current owner membership is not active.')
    }
    if (!oldIndexSnap.exists || oldIndexSnap.get('accountId') !== accountId) {
      throw new HttpsError('failed-precondition', 'Current owner index does not match the account.')
    }
    if (newIndexSnap.exists) throw new HttpsError('failed-precondition', 'The new owner already owns an account.')
    if (!activeMemberships.empty && !(activeMemberships.size === 1 && activeMemberships.docs[0].ref.path === newMemberRef.path)) {
      throw new HttpsError('failed-precondition', 'The new owner already has an active account membership.')
    }
    if (newMemberSnap.exists && newMemberSnap.get('active') === true) {
      throw new HttpsError('failed-precondition', 'The new owner already has active membership in this account.')
    }

    const now = FieldValue.serverTimestamp()
    transaction.update(accountRef, { ownerUid: newOwnerUid, updatedAt: now })
    transaction.update(oldMemberRef, { role: 'staff', active: false, permissions: {}, updatedAt: now })
    if (newMemberSnap.exists) {
      transaction.update(newMemberRef, { role: 'admin', active: true, linkedEntityId: null, permissions: {}, updatedAt: now })
    } else {
      transaction.create(newMemberRef, {
        accountId,
        uid: newOwnerUid,
        role: 'admin',
        active: true,
        permissions: {},
        createdAt: now,
        updatedAt: now,
      })
    }
    transaction.delete(oldIndexRef)
    transaction.create(newIndexRef, { accountId, uid: newOwnerUid, createdAt: now })
  })

  return { accountId, ownerUid: newOwnerUid }
})

export const setPhoneAccess = onCall({ enforceAppCheck: true }, async (request) => {
  const { accountId, role, linkedEntityId, assignedBuildingIds = [], active = true } = request.data ?? {}
  if (typeof accountId !== 'string' || accountId.includes('/') || accountId.includes('\\')) throw new HttpsError('invalid-argument', 'A valid account is required.')
  await requireRole(request, accountId, ['admin'])
  const phone = normalizedPhone(request.data?.phone)
  if (role !== 'owner' && role !== 'worker' && role !== 'staff') throw new HttpsError('invalid-argument', 'Select owner, worker, or staff access.')
  if (typeof active !== 'boolean') throw new HttpsError('invalid-argument', 'Active must be true or false.')
  const permissions = validatedPermissions(request.data?.permissions)
  if (!Array.isArray(assignedBuildingIds) || assignedBuildingIds.some((id) => typeof id !== 'string' || !id || id.includes('/') || id.includes('\\')) || (role !== 'staff' && assignedBuildingIds.length > 0)) {
    throw new HttpsError('invalid-argument', 'Building assignments are valid only for staff and must contain valid building ids.')
  }
  if (active && role === 'staff' && permissions.submitAttendanceForSite === 'edit' && assignedBuildingIds.length === 0) {
    throw new HttpsError('invalid-argument', 'Assign at least one building before enabling site attendance submission.')
  }
  if (active && role === 'staff') {
    const assigned = await Promise.all((assignedBuildingIds as string[]).map((id) => db.doc(`accounts/${accountId}/buildings/${id}`).get()))
    if (assigned.some((row) => !row.exists || row.get('accountId') !== accountId || row.get('deletedAt') != null)) {
      throw new HttpsError('invalid-argument', 'One or more assigned buildings are unavailable.')
    }
  }
  const allowedSections = roleSections[role as keyof typeof roleSections]
  if (Object.keys(permissions).some((section) => !allowedSections.includes(section as Section))) {
    throw new HttpsError('invalid-argument', 'The selected role cannot receive one or more requested sections.')
  }
  const entityId = typeof linkedEntityId === 'string' && linkedEntityId ? linkedEntityId : undefined
  if (entityId && (entityId.includes('/') || entityId.includes('\\'))) throw new HttpsError('invalid-argument', 'Invalid linked record id.')
  if (active && (role === 'owner' || role === 'worker') && !entityId) {
    throw new HttpsError('invalid-argument', 'Owner and worker accounts must link to their matching record.')
  }
  if (active && entityId) {
    const collection = role === 'owner' ? 'owners' : role === 'worker' ? 'workers' : ''
    if (!collection) throw new HttpsError('invalid-argument', 'Staff access cannot link to an owner or worker record.')
    const entity = await db.doc(`accounts/${accountId}/${collection}/${entityId}`).get()
    if (!entity.exists || entity.get('accountId') !== accountId || entity.get('deletedAt') != null) {
      throw new HttpsError('not-found', 'The linked account record is unavailable.')
    }
    if (entity.get('phone') !== phone) {
      throw new HttpsError('failed-precondition', 'The linked record phone number must match the access phone number.')
    }
  }

  const phoneRef = db.doc(`phoneIndex/${encodeURIComponent(phone)}`)
  await db.runTransaction(async (transaction) => {
    const existing = await transaction.get(phoneRef)
    if (existing.exists && existing.get('active') === true && existing.get('accountId') !== accountId) {
      throw new HttpsError('already-exists', 'This phone number already belongs to an active account.')
    }
    const oldUid = existing.get('uid') as string | undefined
    const memberRef = oldUid ? db.doc(`accountMembers/${existing.get('accountId')}_${oldUid}`) : undefined
    const member = memberRef ? await transaction.get(memberRef) : undefined
    const retainsUid = existing.get('accountId') === accountId ? oldUid : undefined
    const targetMemberRef = retainsUid ? db.doc(`accountMembers/${accountId}_${retainsUid}`) : undefined
    const targetMember = targetMemberRef && targetMemberRef.path !== memberRef?.path
      ? await transaction.get(targetMemberRef)
      : member
    const now = FieldValue.serverTimestamp()

    if (memberRef && member?.exists && memberRef.path !== targetMemberRef?.path) {
      transaction.update(memberRef, { active: false, permissions: {}, updatedAt: now })
    }
    transaction.set(phoneRef, {
      phone,
      accountId,
      role,
      linkedEntityId: entityId ?? null,
      assignedBuildingIds: role === 'staff' ? assignedBuildingIds : [],
      permissions,
      active,
      uid: retainsUid ?? null,
      updatedAt: now,
      updatedBy: request.auth!.uid,
    }, { merge: true })
    if (targetMemberRef) {
      transaction.set(targetMemberRef, {
        accountId,
        uid: retainsUid,
        role,
        linkedEntityId: entityId ?? null,
        assignedBuildingIds: role === 'staff' ? assignedBuildingIds : [],
        permissions,
        active,
        ...(targetMember?.exists ? { createdAt: targetMember.get('createdAt') } : { createdAt: now }),
        updatedAt: now,
      })
    }
  })
  return { phone, accountId, role, active }
})

export const listPhoneAccess = onCall({ enforceAppCheck: true }, async (request) => {
  const { accountId } = request.data ?? {}
  if (typeof accountId !== 'string' || accountId.includes('/') || accountId.includes('\\')) {
    throw new HttpsError('invalid-argument', 'A valid account is required.')
  }
  await requireRole(request, accountId, ['admin'])
  const rows = await db.collection('phoneIndex')
    .where('accountId', '==', accountId)
    .orderBy('phone')
    .limit(100)
    .get()
  return {
    users: rows.docs.map((row) => ({
      phone: row.get('phone'),
      role: row.get('role'),
      linkedEntityId: row.get('linkedEntityId') ?? null,
      assignedBuildingIds: row.get('assignedBuildingIds') ?? [],
      permissions: row.get('permissions') ?? {},
      active: row.get('active') === true,
      uid: row.get('uid') ?? null,
    })),
  }
})

export const resolvePhoneMembership = onCall({ enforceAppCheck: true }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign-in is required.')
  const standardPhoneSession = request.auth.token.firebase?.sign_in_provider === 'phone' && typeof request.auth.token.phone_number === 'string'
  const nativePhoneSession = request.auth.token.firebase?.sign_in_provider === 'custom' && request.auth.token.nativeAuthProvider === 'phone' && typeof request.auth.token.nativePhoneNumber === 'string'
  if (!standardPhoneSession && !nativePhoneSession) {
    throw new HttpsError('permission-denied', 'Phone verification is required.')
  }
  const phoneNumber = request.auth.token.phone_number ?? request.auth.token.nativePhoneNumber
  if (!phoneNumber) throw new HttpsError('permission-denied', 'Verified phone number is missing.')
  const phone = normalizedPhone(phoneNumber)
  const phoneRef = db.doc(`phoneIndex/${encodeURIComponent(phone)}`)
  const phoneSnap = await phoneRef.get()
  if (!phoneSnap.exists || phoneSnap.get('active') !== true || phoneSnap.get('phone') !== phone) {
    throw new HttpsError('permission-denied', 'No active account access is assigned to this phone number.')
  }
  const throttleRef = db.doc(`phoneResolutionLimits/${createHash('sha256').update(phone).digest('hex')}`)
  await db.runTransaction(async (transaction) => {
    const throttle = await transaction.get(throttleRef)
    const now = Date.now()
    const windowStart = Number(throttle.get('windowStart') ?? 0)
    const attempts = windowStart > 0 && now - windowStart < 60 * 60 * 1000 ? Number(throttle.get('attempts') ?? 0) : 0
    if (attempts >= 10) throw new HttpsError('resource-exhausted', 'Too many account-resolution attempts. Try again later.')
    transaction.set(throttleRef, { windowStart: attempts === 0 ? now : windowStart, attempts: attempts + 1, updatedAt: FieldValue.serverTimestamp() })
  })
  const accountId = String(phoneSnap.get('accountId'))
  const role = phoneSnap.get('role') as Role
  const uid = request.auth.uid
  const memberRef = db.doc(`accountMembers/${accountId}_${uid}`)
  const accountRef = db.doc(`accounts/${accountId}`)
  const authUser = await getAuth().getUser(uid)
  if (authUser.phoneNumber !== phone) throw new HttpsError('permission-denied', 'Authenticated phone does not match the assigned phone.')
  const linkedEntityId = phoneSnap.get('linkedEntityId') as string | undefined
  if (role === 'owner' || role === 'worker') {
    const collection = role === 'owner' ? 'owners' : 'workers'
    const entity = linkedEntityId ? await db.doc(`accounts/${accountId}/${collection}/${linkedEntityId}`).get() : undefined
    if (!entity?.exists || entity.get('phone') !== phone || entity.get('deletedAt') != null) {
      throw new HttpsError('failed-precondition', 'The linked account record no longer matches this phone login.')
    }
  }
  await db.runTransaction(async (transaction) => {
    const [account, member, ownerIndex, latestPhone, latestEntity, otherMemberships] = await Promise.all([
      transaction.get(accountRef),
      transaction.get(memberRef),
      transaction.get(db.doc(`adminAccountIndex/${uid}`)),
      transaction.get(phoneRef),
      linkedEntityId
        ? transaction.get(db.doc(`accounts/${accountId}/${role === 'owner' ? 'owners' : role === 'worker' ? 'workers' : 'staff'}/${linkedEntityId}`))
        : Promise.resolve(undefined),
      transaction.get(db.collection('accountMembers').where('uid', '==', uid).where('active', '==', true)),
    ])
    if (!account.exists || account.get('status') !== 'active' || account.get('serviceEnabled') === false) throw new HttpsError('failed-precondition', 'Account is unavailable.')
    if (ownerIndex.exists) throw new HttpsError('failed-precondition', 'This Google account already owns a different account.')
    if (!latestPhone.exists || latestPhone.get('active') !== true || latestPhone.get('accountId') !== accountId || latestPhone.get('phone') !== phone) {
      throw new HttpsError('permission-denied', 'Phone access changed while signing in.')
    }
    if ((role === 'owner' || role === 'worker') && (!latestEntity?.exists || latestEntity.get('phone') !== phone || latestEntity.get('deletedAt') != null)) {
      throw new HttpsError('failed-precondition', 'The linked account record changed while signing in.')
    }
    const latestRole = latestPhone.get('role') as Role
    if (latestRole !== role || latestPhone.get('linkedEntityId') !== (phoneSnap.get('linkedEntityId') ?? null)) {
      throw new HttpsError('failed-precondition', 'Phone access changed while signing in. Please retry.')
    }
    if (JSON.stringify(latestPhone.get('assignedBuildingIds') ?? []) !== JSON.stringify(phoneSnap.get('assignedBuildingIds') ?? [])) {
      throw new HttpsError('failed-precondition', 'Phone building assignments changed while signing in. Please retry.')
    }
    if (!otherMemberships.empty && !otherMemberships.docs.some((row) => row.ref.path === memberRef.path)) {
      throw new HttpsError('failed-precondition', 'This phone login already has an active account membership.')
    }
    const profile = latestPhone.data()!
    const now = FieldValue.serverTimestamp()
    transaction.set(memberRef, {
      accountId,
      uid,
      role: latestRole,
      linkedEntityId: profile.linkedEntityId ?? null,
      assignedBuildingIds: profile.assignedBuildingIds ?? [],
      permissions: profile.permissions ?? {},
      active: true,
      ...(member.exists ? { createdAt: member.get('createdAt') } : { createdAt: now }),
      updatedAt: now,
    })
    transaction.update(phoneRef, { uid, updatedAt: now })
  })
  return { accountId, role: phoneSnap.get('role') as Role }
})

export const getPortalData = onCall({ enforceAppCheck: true }, async (request) => {
  const { accountId } = request.data ?? {}
  if (typeof accountId !== 'string' || accountId.includes('/') || accountId.includes('\\')) {
    throw new HttpsError('invalid-argument', 'A valid account is required.')
  }
  return buildPortal(request, accountId)
})

export const setAccountServiceAvailability = onCall({ enforceAppCheck: true }, async (request) => {
  if (!request.auth || (request.auth.token.firebase?.sign_in_provider !== 'google.com' && !(request.auth.token.firebase?.sign_in_provider === 'custom' && request.auth.token.nativeAuthProvider === 'google.com'))) {
    throw new HttpsError('permission-denied', 'A Google admin session is required.')
  }
  const { accountId, enabled } = request.data ?? {}
  if (typeof accountId !== 'string' || accountId.includes('/') || accountId.includes('\\') || typeof enabled !== 'boolean') {
    throw new HttpsError('invalid-argument', 'A valid account and enabled state are required.')
  }
  const accountRef = db.doc(`accounts/${accountId}`)
  const memberRef = db.doc(`accountMembers/${accountId}_${request.auth.uid}`)
  await db.runTransaction(async (transaction) => {
    const [account, member] = await Promise.all([transaction.get(accountRef), transaction.get(memberRef)])
    if (!account.exists || account.get('ownerUid') !== request.auth!.uid || !member.exists || member.get('accountId') !== accountId || member.get('uid') !== request.auth!.uid || member.get('active') !== true || member.get('role') !== 'admin') {
      throw new HttpsError('permission-denied', 'Only the current account owner can change service availability.')
    }
    transaction.update(accountRef, { serviceEnabled: enabled, serviceUpdatedAt: FieldValue.serverTimestamp(), serviceUpdatedBy: request.auth!.uid })
  })
  return { accountId, enabled }
})

export const getAccountServiceAvailability = onCall({ enforceAppCheck: true }, async (request) => {
  if (!request.auth || (request.auth.token.firebase?.sign_in_provider !== 'google.com' && !(request.auth.token.firebase?.sign_in_provider === 'custom' && request.auth.token.nativeAuthProvider === 'google.com'))) {
    throw new HttpsError('permission-denied', 'A Google admin session is required.')
  }
  const { accountId } = request.data ?? {}
  if (typeof accountId !== 'string' || accountId.includes('/') || accountId.includes('\\')) throw new HttpsError('invalid-argument', 'A valid account is required.')
  const [account, member] = await Promise.all([
    db.doc(`accounts/${accountId}`).get(),
    db.doc(`accountMembers/${accountId}_${request.auth.uid}`).get(),
  ])
  if (!account.exists || account.get('ownerUid') !== request.auth.uid || !member.exists || member.get('accountId') !== accountId || member.get('uid') !== request.auth.uid || member.get('active') !== true || member.get('role') !== 'admin') {
    throw new HttpsError('permission-denied', 'Only the current account owner can inspect service availability.')
  }
  return { enabled: account.get('serviceEnabled') !== false }
})

export const submitAttendance = onCall({ enforceAppCheck: true }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign-in is required.')
  const { accountId, buildingId, moldId, date, blocks, notes, workerId: requestedWorkerId } = request.data ?? {}
  if (typeof accountId !== 'string' || accountId.includes('/') || accountId.includes('\\')) throw new HttpsError('invalid-argument', 'A valid account is required.')
  if (typeof buildingId !== 'string' || !buildingId || buildingId.includes('/') || buildingId.includes('\\')) throw new HttpsError('invalid-argument', 'Select a valid building.')
  if (moldId != null && (typeof moldId !== 'string' || !moldId || moldId.includes('/') || moldId.includes('\\'))) throw new HttpsError('invalid-argument', 'Select a valid floor.')
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(`${date}T00:00:00.000Z`).toISOString().slice(0, 10) !== date) {
    throw new HttpsError('invalid-argument', 'Enter a valid attendance date.')
  }
  if (!Array.isArray(blocks) || blocks.length < 1 || blocks.length > 3 || blocks.some((block) => !Number.isInteger(block) || block < 1 || block > 3) || new Set(blocks).size !== blocks.length) {
    throw new HttpsError('invalid-argument', 'Choose one or more valid shift blocks.')
  }
  if (notes != null && (typeof notes !== 'string' || notes.length > 500)) throw new HttpsError('invalid-argument', 'Notes must be 500 characters or fewer.')

  const member = await requireRole(request, accountId, ['worker', 'staff'])
  const permissionSection = member.role === 'worker' ? 'submitAttendance' : 'submitAttendanceForSite'
  await requirePermission(request, accountId, permissionSection, 'edit')
  if (member.role === 'worker' && !member.linkedEntityId) throw new HttpsError('failed-precondition', 'This worker membership is not linked to a worker record.')
  if (member.role === 'staff' && (typeof requestedWorkerId !== 'string' || !requestedWorkerId || requestedWorkerId.includes('/') || requestedWorkerId.includes('\\'))) {
    throw new HttpsError('invalid-argument', 'Select a worker for this site submission.')
  }
  if (member.role === 'staff' && !Array.isArray((member as typeof member & { assignedBuildingIds?: unknown }).assignedBuildingIds)) {
    throw new HttpsError('permission-denied', 'No building assignments are configured for this staff account.')
  }
  const assignedBuildingIds = (member as typeof member & { assignedBuildingIds?: string[] }).assignedBuildingIds ?? []
  if (member.role === 'staff' && !assignedBuildingIds.includes(buildingId)) throw new HttpsError('permission-denied', 'This building is not assigned to your staff account.')
  const workerId = member.role === 'worker' ? member.linkedEntityId! : requestedWorkerId as string

  const [building, worker, mold] = await Promise.all([
    db.doc(`accounts/${accountId}/buildings/${buildingId}`).get(),
    db.doc(`accounts/${accountId}/workers/${workerId}`).get(),
    moldId ? db.doc(`accounts/${accountId}/molds/${moldId}`).get() : Promise.resolve(undefined),
  ])
  if (!building.exists || building.get('accountId') !== accountId || building.get('deletedAt') != null) throw new HttpsError('not-found', 'The selected building is unavailable.')
  if (!worker.exists || worker.get('accountId') !== accountId || worker.get('deletedAt') != null || worker.get('active') !== true) throw new HttpsError('not-found', 'The selected worker is unavailable.')
  if (moldId && (!mold?.exists || mold.get('accountId') !== accountId || mold.get('deletedAt') != null || mold.get('buildingId') !== buildingId)) {
    throw new HttpsError('not-found', 'The selected floor is unavailable for this building.')
  }

  const id = randomUUID()
  const now = FieldValue.serverTimestamp()
  const submittedBy = request.auth.uid
  const submissionRef = db.doc(`accounts/${accountId}/attendanceSubmissions/${id}`)
  await db.runTransaction(async (transaction) => {
    const submissionBuilding = await transaction.get(db.doc(`accounts/${accountId}/buildings/${buildingId}`))
    const submissionWorker = await transaction.get(db.doc(`accounts/${accountId}/workers/${workerId}`))
    const submissionMold = moldId ? await transaction.get(db.doc(`accounts/${accountId}/molds/${moldId}`)) : undefined
    const markerRefs = blocks.map((block: number) => db.doc(`attendanceBlocks/${accountId}_${workerId}_${date}_${block}`))
    const markers = await Promise.all(markerRefs.map((ref) => transaction.get(ref)))
    if (!submissionBuilding.exists || submissionBuilding.get('deletedAt') != null || !submissionWorker.exists || submissionWorker.get('deletedAt') != null || submissionWorker.get('active') !== true || (moldId && (!submissionMold?.exists || submissionMold.get('deletedAt') != null || submissionMold.get('buildingId') !== buildingId))) {
      throw new HttpsError('failed-precondition', 'The selected worker, building, or floor changed before submission was saved.')
    }
    if (markers.some((marker) => marker.exists)) {
      throw new HttpsError('already-exists', 'One or more selected shift blocks are already recorded for this worker and date.')
    }
    const pending = await transaction.get(db.collection(`accounts/${accountId}/attendanceSubmissions`)
      .where('workerId', '==', workerId).where('date', '==', date).where('status', '==', 'pending'))
    if (pending.docs.some((row) => (row.get('blocks') as number[]).some((block) => blocks.includes(block)))) {
      throw new HttpsError('already-exists', 'A pending submission already includes one or more selected blocks for this worker and date.')
    }
    transaction.create(submissionRef, {
    id,
    accountId,
    workerId,
    submittedBy,
    submitterRole: member.role,
    buildingId,
    moldId: moldId ?? null,
    date,
    blocks: [...blocks].sort((a: number, b: number) => a - b),
    notes: typeof notes === 'string' ? notes.trim().slice(0, 500) : '',
    status: 'pending',
    createdAt: now,
    updatedAt: now,
    })
  })
  return { submissionId: id, status: 'pending' }
})

export const listAttendanceSubmissions = onCall({ enforceAppCheck: true }, async (request) => {
  const { accountId } = request.data ?? {}
  if (typeof accountId !== 'string' || accountId.includes('/') || accountId.includes('\\')) throw new HttpsError('invalid-argument', 'A valid account is required.')
  await requireRole(request, accountId, ['admin'])
  const rows = await db.collection(`accounts/${accountId}/attendanceSubmissions`).where('status', '==', 'pending').limit(100).get()
  const submissions = await Promise.all(rows.docs.map(async (row) => {
    const [building, worker, mold] = await Promise.all([
      db.doc(`accounts/${accountId}/buildings/${row.get('buildingId')}`).get(),
      row.get('workerId') ? db.doc(`accounts/${accountId}/workers/${row.get('workerId')}`).get() : Promise.resolve(undefined),
      row.get('moldId') ? db.doc(`accounts/${accountId}/molds/${row.get('moldId')}`).get() : Promise.resolve(undefined),
    ])
    return {
      id: row.id,
      workerId: row.get('workerId') ?? null,
      workerName: worker?.get('name') ?? 'Unknown worker',
      submittedBy: row.get('submittedBy'),
      submitterRole: row.get('submitterRole'),
      buildingId: row.get('buildingId'),
      buildingName: building?.get('location') ?? 'Unknown building',
      moldId: row.get('moldId') ?? null,
      floorName: mold?.get('floorName') ?? '',
      date: row.get('date'),
      blocks: row.get('blocks'),
      notes: row.get('notes') ?? '',
      createdAt: row.get('createdAt'),
    }
  }))
  return { submissions }
})

async function reconcileLifecycleForBuilding(accountId: string, buildingId: string): Promise<void> {
  const buildingRef = db.doc(`accounts/${accountId}/buildings/${buildingId}`)
  const [building, molds, attendance, transactions] = await Promise.all([
    buildingRef.get(),
    readAllPages(db.collection(`accounts/${accountId}/molds`).where('buildingId', '==', buildingId)),
    readAllPages(db.collection(`accounts/${accountId}/attendance`).where('buildingId', '==', buildingId)),
    readAllPages(db.collection(`accounts/${accountId}/syncedTransactions`).where('subCategory', '==', 'OwnerReceipt')),
  ])
  if (!building.exists || building.get('deletedAt') != null) return
  const activeMolds = molds.filter((row) => row.get('accountId') === accountId && row.get('deletedAt') == null)
  const activeAttendance = attendance.filter((row) => row.get('accountId') === accountId && row.get('deletedAt') == null)
  const activeTransactions = transactions.filter((row) => row.get('accountId') === accountId && row.get('buildingId') === buildingId && row.get('deletedAt') == null)

  const startsByMold = new Map<string, string>()
  const attendanceByMold = new Map<string, string[]>()
  for (const row of activeAttendance) {
    const moldId = row.get('moldId'), date = row.get('date')
    if (typeof moldId !== 'string' || typeof date !== 'string') continue
    const dates = attendanceByMold.get(moldId) ?? []
    dates.push(date)
    attendanceByMold.set(moldId, dates)
  }
  const receiptsByMold = new Map<string, number>()
  const receiptDates: string[] = []
  for (const transaction of activeTransactions) {
    if (transaction.get('assignmentStatus') !== 'assigned') continue
    if (transaction.get('locallyDeleted') === true) continue
    const settlementStatus = transaction.get('status')
    if (settlementStatus != null && settlementStatus !== 'confirmed') continue
    const moldId = transaction.get('moldId')
    if (typeof moldId === 'string') receiptsByMold.set(moldId, (receiptsByMold.get(moldId) ?? 0) + Number(transaction.get('amount') || 0))
    const date = transaction.get('date')
    if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) receiptDates.push(date)
  }

  const writes: { ref: DocumentReference; data: Record<string, unknown> }[] = []
  const workStatuses: string[] = []
  const billedMolds = activeMolds.filter((mold) => Number(mold.get('billAmount') || 0) > 0)
  let allPaid = billedMolds.length > 0
  for (const mold of activeMolds) {
    const existingStart = mold.get('startDate') as string | undefined
    const dates = attendanceByMold.get(mold.id) ?? []
    const startDate = existingStart ?? dates.sort()[0]
    if (startDate) startsByMold.set(mold.id, startDate)
    const billAmount = Number(mold.get('billAmount') || 0)
    const received = receiptsByMold.get(mold.id) ?? 0
    const paymentStatus = !billAmount ? 'Not Billed' : received <= 0 ? 'Billed' : received < billAmount ? 'Partly Paid' : 'Paid'
    const completedDate = mold.get('completedDate') as string | undefined
    const removedDate = mold.get('removedDate') as string | undefined
    const workStatus = billAmount > 0 && received >= billAmount ? 'Cleared'
      : removedDate ? 'Material Removed'
        : completedDate ? 'Completed'
          : startDate || dates.length ? 'In Progress' : 'Not Started'
    workStatuses.push(workStatus)
    if (billAmount > 0 && received < billAmount) allPaid = false
    const patch: Record<string, unknown> = {}
    if (!existingStart && startDate) patch.startDate = startDate
    if (mold.get('paymentStatus') !== paymentStatus) patch.paymentStatus = paymentStatus
    if (mold.get('workStatus') !== workStatus) patch.workStatus = workStatus
    if (Object.keys(patch).length) writes.push({ ref: mold.ref, data: patch })
  }

  const currentStatus = building.get('status') as string
  const rollup = !workStatuses.length || workStatuses.every((status) => status === 'Not Started') ? 'Yet to Start'
    : workStatuses.every((status) => ['Completed', 'Material Removed', 'Cleared'].includes(status)) ? 'On Hold' : 'In Progress'
  const nextStatus = allPaid && ['Completed', 'Cleared', 'Closed'].includes(currentStatus) ? 'Cleared'
    : currentStatus === 'Completed' ? 'Completed' : rollup
  const isCleared = nextStatus === 'Cleared'
  const startOverride = building.get('startDateOverride') as string | undefined
  const endOverride = building.get('endDateOverride') as string | undefined
  const nextStartDate = (isCleared ? undefined : startOverride) ?? [...startsByMold.values()].sort()[0]
  const nextEndDate = isCleared ? receiptDates.sort().at(-1) : endOverride
  const buildingPatch: Record<string, unknown> = {}
  if (nextStatus !== currentStatus) buildingPatch.status = nextStatus
  if (building.get('startDate') !== nextStartDate) buildingPatch.startDate = nextStartDate ?? FieldValue.delete()
  if (building.get('endDate') !== nextEndDate) buildingPatch.endDate = nextEndDate ?? FieldValue.delete()
  if (isCleared && startOverride !== undefined) buildingPatch.startDateOverride = FieldValue.delete()
  if (isCleared && endOverride !== undefined) buildingPatch.endDateOverride = FieldValue.delete()
  if (Object.keys(buildingPatch).length) writes.push({ ref: buildingRef, data: buildingPatch })

  for (let offset = 0; offset < writes.length; offset += 450) {
    const batch = db.batch()
    for (const write of writes.slice(offset, offset + 450)) {
      batch.update(write.ref, { ...write.data, updatedAt: FieldValue.serverTimestamp(), updatedBy: 'system:lifecycle' })
    }
    await batch.commit()
  }
}

export const reconcileLifecycleOnTransactionWrite = onDocumentWritten(
  'accounts/{accountId}/syncedTransactions/{transactionId}',
  async (event) => {
    const buildingIds = new Set<string>()
    for (const snapshot of [event.data?.before, event.data?.after]) {
      if (!snapshot?.exists || snapshot.get('deletedAt') != null || snapshot.get('subCategory') !== 'OwnerReceipt') continue
      const buildingId = snapshot.get('buildingId')
      if (typeof buildingId === 'string') buildingIds.add(buildingId)
    }
    for (const buildingId of buildingIds) await reconcileLifecycleForBuilding(event.params.accountId, buildingId)
  },
)

export const reconcileLifecycleOnAttendanceWrite = onDocumentWritten(
  'accounts/{accountId}/attendance/{attendanceId}',
  async (event) => {
    const buildingIds = new Set<string>()
    for (const snapshot of [event.data?.before, event.data?.after]) {
      if (!snapshot?.exists || snapshot.get('deletedAt') != null) continue
      const buildingId = snapshot.get('buildingId')
      if (typeof buildingId === 'string') buildingIds.add(buildingId)
    }
    for (const buildingId of buildingIds) await reconcileLifecycleForBuilding(event.params.accountId, buildingId)
  },
)

export const reconcileLifecycleOnMoldWrite = onDocumentWritten(
  'accounts/{accountId}/molds/{moldId}',
  async (event) => {
    const buildingIds = new Set<string>()
    for (const snapshot of [event.data?.before, event.data?.after]) {
      if (!snapshot?.exists || snapshot.get('deletedAt') != null) continue
      const buildingId = snapshot.get('buildingId')
      if (typeof buildingId === 'string') buildingIds.add(buildingId)
    }
    for (const buildingId of buildingIds) await reconcileLifecycleForBuilding(event.params.accountId, buildingId)
  },
)

export const reviewAttendanceSubmission = onCall({ enforceAppCheck: true }, async (request) => {
  const { accountId, submissionId, decision } = request.data ?? {}
  if (typeof accountId !== 'string' || accountId.includes('/') || accountId.includes('\\')) throw new HttpsError('invalid-argument', 'A valid account is required.')
  if (typeof submissionId !== 'string' || !submissionId || submissionId.includes('/') || submissionId.includes('\\')) throw new HttpsError('invalid-argument', 'A valid submission is required.')
  if (decision !== 'approve' && decision !== 'reject') throw new HttpsError('invalid-argument', 'Choose approve or reject.')
  await requireRole(request, accountId, ['admin'])
  const submissionRef = db.doc(`accounts/${accountId}/attendanceSubmissions/${submissionId}`)
  let approvedBuildingId: string | undefined

  await db.runTransaction(async (transaction) => {
    const submission = await transaction.get(submissionRef)
    if (!submission.exists || submission.get('accountId') !== accountId || submission.get('status') !== 'pending') {
      throw new HttpsError('failed-precondition', 'This attendance submission is no longer pending.')
    }
    const workerId = submission.get('workerId') as string | null
    const buildingId = submission.get('buildingId') as string
    const moldId = submission.get('moldId') as string | null
    const date = submission.get('date') as string
    const blocks = submission.get('blocks') as number[]
    if (!workerId || typeof workerId !== 'string' || typeof buildingId !== 'string' || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Array.isArray(blocks) || blocks.length < 1 || blocks.length > 3 || blocks.some((block) => !Number.isInteger(block) || block < 1 || block > 3) || new Set(blocks).size !== blocks.length) {
      throw new HttpsError('failed-precondition', 'The submission contains invalid attendance data.')
    }

    if (decision === 'reject') {
      transaction.update(submissionRef, { status: 'rejected', reviewedBy: request.auth!.uid, reviewedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() })
      return
    }

    const attendanceId = randomUUID()
    const workerRef = db.doc(`accounts/${accountId}/workers/${workerId}`)
    const buildingRef = db.doc(`accounts/${accountId}/buildings/${buildingId}`)
    const moldRef = moldId ? db.doc(`accounts/${accountId}/molds/${moldId}`) : undefined
    const markerRefs = blocks.map((block) => db.doc(`attendanceBlocks/${accountId}_${workerId}_${date}_${block}`))
    const [worker, building, mold, ...markers] = await Promise.all([
      transaction.get(workerRef), transaction.get(buildingRef), moldRef ? transaction.get(moldRef) : Promise.resolve(undefined),
      ...markerRefs.map((ref) => transaction.get(ref)),
    ])
    if (!worker.exists || worker.get('deletedAt') != null || !building.exists || building.get('deletedAt') != null) {
      throw new HttpsError('failed-precondition', 'The worker or building is no longer available.')
    }
    if (worker.get('active') !== true || building.get('accountId') !== accountId || worker.get('accountId') !== accountId) {
      throw new HttpsError('failed-precondition', 'The worker or building is no longer active in this account.')
    }
    if (moldRef && (!mold?.exists || mold.get('deletedAt') != null || mold.get('buildingId') !== buildingId)) {
      throw new HttpsError('failed-precondition', 'The selected floor is no longer available.')
    }
    if (markers.some((marker) => marker.exists)) throw new HttpsError('already-exists', 'One or more selected shift blocks are already recorded for this worker and date.')
    const otherPending = await transaction.get(db.collection(`accounts/${accountId}/attendanceSubmissions`)
      .where('workerId', '==', workerId).where('date', '==', date).where('status', '==', 'pending'))
    if (otherPending.docs.some((row) => row.id !== submissionId && (row.get('blocks') as number[]).some((block) => blocks.includes(block)))) {
      throw new HttpsError('already-exists', 'Another pending submission already includes one or more selected blocks.')
    }

    const now = FieldValue.serverTimestamp()
    transaction.create(db.doc(`accounts/${accountId}/attendance/${attendanceId}`), {
      id: attendanceId, accountId, workerId, buildingId, ...(moldId ? { moldId } : {}), date,
      blocks, dayFraction: Math.min(1.5, blocks.length * 0.5), notes: submission.get('notes') ?? '',
      createdAt: now, createdBy: request.auth!.uid, updatedAt: now, updatedBy: request.auth!.uid,
      deletedAt: null, deletedBy: null,
    })
    markerRefs.forEach((ref, index) => transaction.create(ref, {
      accountId, workerId, date, block: blocks[index], attendanceId,
      createdBy: request.auth!.uid, createdAt: now,
    }))
    transaction.update(submissionRef, {
      status: 'approved', attendanceId, reviewedBy: request.auth!.uid,
      reviewedAt: now, updatedAt: now,
    })
    approvedBuildingId = buildingId
  })
  if (decision === 'approve' && approvedBuildingId) await reconcileLifecycleForBuilding(accountId, approvedBuildingId)
  return { submissionId, decision }
})

export const scheduledLifecycleReconciliation = onSchedule({
  schedule: 'every day 00:15',
  timeZone: 'Asia/Kolkata',
  region: 'asia-south1',
  maxInstances: 1,
}, async () => {
  const dateParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date())
  const datePart = (type: string) => dateParts.find((part) => part.type === type)?.value ?? ''
  const today = `${datePart('year')}-${datePart('month')}-${datePart('day')}`
  const accounts = await readAllPages(db.collection('accounts').where('status', '==', 'active'))
  for (const account of accounts) {
    const accountId = account.id
    if (account.get('serviceEnabled') === false) continue
    const [buildings, molds, transactions, attendance] = await Promise.all([
      readAllPages(db.collection(`accounts/${accountId}/buildings`).where('accountId', '==', accountId).where('deletedAt', '==', null)),
      readAllPages(db.collection(`accounts/${accountId}/molds`).where('accountId', '==', accountId).where('deletedAt', '==', null)),
      readAllPages(db.collection(`accounts/${accountId}/syncedTransactions`).where('accountId', '==', accountId).where('deletedAt', '==', null).where('subCategory', '==', 'OwnerReceipt')),
      readAllPages(db.collection(`accounts/${accountId}/attendance`).where('accountId', '==', accountId).where('deletedAt', '==', null)),
    ])
    const attendanceByMold = new Map<string, string[]>()
    for (const row of attendance) {
      const moldId = row.get('moldId')
      const date = row.get('date')
      if (typeof moldId !== 'string' || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
      const dates = attendanceByMold.get(moldId) ?? []
      dates.push(date)
      attendanceByMold.set(moldId, dates)
    }
    const startDatesByMold = new Map<string, string>()
    const moldsByBuilding = new Map<string, typeof molds>()
    for (const mold of molds) {
      const buildingId = String(mold.get('buildingId') ?? '')
      const group = moldsByBuilding.get(buildingId) ?? []
      group.push(mold)
      moldsByBuilding.set(buildingId, group)
      const startDate = mold.get('startDate') as string | undefined
      const attendanceDates = attendanceByMold.get(mold.id) ?? []
      const attendanceStart = attendanceDates.length ? attendanceDates.reduce((earliest, date) => date < earliest ? date : earliest) : undefined
      if (startDate || attendanceStart) startDatesByMold.set(mold.id, startDate || attendanceStart!)
    }
    const receiptsByMold = new Map<string, number>()
    const receiptDatesByBuilding = new Map<string, string[]>()
    for (const transaction of transactions) {
      if (transaction.get('assignmentStatus') !== 'assigned') continue
      if (transaction.get('locallyDeleted') === true) continue
      const settlementStatus = transaction.get('status')
      if (settlementStatus != null && settlementStatus !== 'confirmed') continue
      const buildingId = transaction.get('buildingId')
      const date = transaction.get('date')
      const amount = Number(transaction.get('amount') || 0)
      if (typeof buildingId === 'string') {
        if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
          const dates = receiptDatesByBuilding.get(buildingId) ?? []
          dates.push(date)
          receiptDatesByBuilding.set(buildingId, dates)
        }
      }
      const moldId = transaction.get('moldId')
      if (typeof moldId === 'string') receiptsByMold.set(moldId, (receiptsByMold.get(moldId) ?? 0) + amount)
    }
    let batch = db.batch()
    let writes = 0
    const flush = async () => {
      if (!writes) return
      await batch.commit()
      batch = db.batch()
      writes = 0
    }
    for (const mold of molds) {
      const status = mold.get('workStatus') as string
      const startDate = startDatesByMold.get(mold.id)
      const completedDate = mold.get('completedDate') as string | undefined
      const removedDate = mold.get('removedDate') as string | undefined
      const billAmount = Number(mold.get('billAmount') || 0)
      const received = receiptsByMold.get(mold.id) ?? 0
      const nextWorkStatus = (billAmount > 0 && received >= billAmount) ? 'Cleared'
        : removedDate ? 'Material Removed'
        : completedDate ? 'Completed'
          : startDate ? 'In Progress' : 'Not Started'
      const nextPaymentStatus = !billAmount ? 'Not Billed' : received <= 0 ? 'Billed' : received < billAmount ? 'Partly Paid' : 'Paid'
      const patch: Record<string, unknown> = {}
      if (!mold.get('startDate') && startDate) patch.startDate = startDate
      if (status !== nextWorkStatus) patch.workStatus = nextWorkStatus
      if (mold.get('paymentStatus') !== nextPaymentStatus) patch.paymentStatus = nextPaymentStatus
      if (Object.keys(patch).length) {
        batch.update(mold.ref, { ...patch, updatedAt: FieldValue.serverTimestamp(), updatedBy: 'system:lifecycle' })
        writes++
        if (writes >= 450) await flush()
      }
    }
    for (const building of buildings) {
      const molds = moldsByBuilding.get(building.id) ?? []
      const work = molds.map((mold) => {
        const startDate = startDatesByMold.get(mold.id)
        const completedDate = mold.get('completedDate') as string | undefined
        const removedDate = mold.get('removedDate') as string | undefined
        const billAmount = Number(mold.get('billAmount') || 0)
        const received = receiptsByMold.get(mold.id) ?? 0
        return billAmount > 0 && received >= billAmount ? 'Cleared'
          : removedDate ? 'Material Removed'
          : completedDate ? 'Completed'
            : startDate ? 'In Progress' : 'Not Started'
      })
      const currentStatus = building.get('status') as string
      let nextStatus = currentStatus
      const rollup = work.length === 0 || work.every((status) => status === 'Not Started') ? 'Yet to Start'
        : work.every((status) => ['Completed', 'Material Removed', 'Cleared'].includes(status)) ? 'On Hold' : 'In Progress'
      if (currentStatus !== 'Completed' && currentStatus !== 'Cleared' && currentStatus !== 'Closed') nextStatus = rollup
      const startDates = molds.map((mold) => startDatesByMold.get(mold.id)).filter((value): value is string => !!value)
      const nextStartDate = startDates.length ? startDates.sort()[0] : undefined
      const billedMolds = molds.filter((mold) => Number(mold.get('billAmount') || 0) > 0)
      const allPaid = billedMolds.length > 0 && billedMolds.every((mold) => (receiptsByMold.get(mold.id) ?? 0) >= Number(mold.get('billAmount') || 0))
      if (allPaid && (currentStatus === 'Completed' || currentStatus === 'Cleared' || currentStatus === 'Closed')) nextStatus = 'Cleared'
      else if (currentStatus === 'Cleared' || currentStatus === 'Closed') nextStatus = rollup
      const receiptDates = receiptDatesByBuilding.get(building.id) ?? []
      const clearedAt = allPaid && receiptDates.length ? receiptDates.sort().at(-1) : undefined
      const startOverride = building.get('startDateOverride') as string | undefined
      const endOverride = building.get('endDateOverride') as string | undefined
      const isCleared = nextStatus === 'Cleared'
      const effectiveStartDate = isCleared ? nextStartDate : startOverride ?? nextStartDate
      const effectiveEndDate = isCleared ? clearedAt : endOverride
      const patch: Record<string, unknown> = {}
      if (nextStatus !== currentStatus) patch.status = nextStatus
      if (building.get('startDate') !== effectiveStartDate) patch.startDate = effectiveStartDate ?? FieldValue.delete()
      if (building.get('endDate') !== effectiveEndDate) patch.endDate = effectiveEndDate ?? FieldValue.delete()
      if (isCleared && startOverride !== undefined) patch.startDateOverride = FieldValue.delete()
      if (isCleared && endOverride !== undefined) patch.endDateOverride = FieldValue.delete()
      if (Object.keys(patch).length) {
        batch.update(building.ref, { ...patch, updatedAt: FieldValue.serverTimestamp(), updatedBy: 'system:lifecycle' })
        writes++
      }
      if (writes >= 450) await flush()
    }
    await flush()
  }
})
