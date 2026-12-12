import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https'
import { getFirestore } from 'firebase-admin/firestore'

export type Role = 'admin' | 'owner' | 'worker' | 'staff'
export type Section =
  | 'ownAttendance'
  | 'ownWageFoodPayments'
  | 'ownWeeklyBalance'
  | 'submitAttendance'
  | 'theirBuildings'
  | 'floorProgress'
  | 'bills'
  | 'receiptsOutstanding'
  | 'assignedBuildings'
  | 'submitAttendanceForSite'
export type Level = 'none' | 'view' | 'edit'

type Membership = {
  accountId: string
  uid: string
  role: Role
  active: boolean
  permissions?: Partial<Record<Section, Level>>
  linkedEntityId?: string
  assignedBuildingIds?: string[]
}

export async function requireMembership(request: CallableRequest, accountId: string): Promise<Membership> {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign-in is required.')
  const db = getFirestore()
  const memberRef = db.doc(`accountMembers/${accountId}_${request.auth.uid}`)
  const [snap, account] = await Promise.all([
    memberRef.get(),
    db.doc(`accounts/${accountId}`).get(),
  ])
  const member = snap.data() as Membership | undefined
  if (!member || !member.active || member.accountId !== accountId || member.uid !== request.auth.uid) {
    throw new HttpsError('permission-denied', 'Active account membership is required.')
  }
  if (!account.exists || account.get('status') !== 'active') {
    throw new HttpsError('failed-precondition', 'Account is unavailable.')
  }
  if (account.get('serviceEnabled') === false) {
    throw new HttpsError('unavailable', 'This account is temporarily unavailable. Contact the account administrator.')
  }
  if (member.role === 'admin' && account.get('ownerUid') !== request.auth.uid) {
    throw new HttpsError('permission-denied', 'Admin membership is not the current account owner.')
  }
  if (member.role !== 'admin') {
    const phoneNumber = request.auth.token.phone_number ?? request.auth.token.nativePhoneNumber
    const firebaseProvider = request.auth.token.firebase?.sign_in_provider
    const nativeProvider = request.auth.token.nativeAuthProvider
    const standardPhoneSession = firebaseProvider === 'phone' && typeof request.auth.token.phone_number === 'string'
    const nativePhoneSession = firebaseProvider === 'custom' && nativeProvider === 'phone' && typeof request.auth.token.nativePhoneNumber === 'string'
    if ((!standardPhoneSession && !nativePhoneSession) || typeof phoneNumber !== 'string') {
      throw new HttpsError('permission-denied', 'A verified phone session is required for non-admin access.')
    }
    const phoneAccess = await db.doc(`phoneIndex/${encodeURIComponent(phoneNumber)}`).get()
    if (!phoneAccess.exists || phoneAccess.get('active') !== true || phoneAccess.get('uid') !== request.auth.uid || phoneAccess.get('accountId') !== accountId || phoneAccess.get('role') !== member.role || (phoneAccess.get('linkedEntityId') ?? undefined) !== member.linkedEntityId) {
      throw new HttpsError('permission-denied', 'Phone access was revoked or changed.')
    }
  }
  return member
}

export async function requireRole(request: CallableRequest, accountId: string, roles: Role[]): Promise<Membership> {
  const member = await requireMembership(request, accountId)
  if (!roles.includes(member.role)) throw new HttpsError('permission-denied', 'Your account role cannot perform this action.')
  return member
}

export async function requirePermission(
  request: CallableRequest,
  accountId: string,
  section: Section,
  minimum: Exclude<Level, 'none'>,
): Promise<Membership> {
  const member = await requireMembership(request, accountId)
  if (member.role === 'admin') return member
  const actual = member.permissions?.[section] ?? 'none'
  const allowed = minimum === 'view' ? actual === 'view' || actual === 'edit' : actual === 'edit'
  if (!allowed) throw new HttpsError('permission-denied', `Missing ${minimum} permission for ${section}.`)
  return member
}
