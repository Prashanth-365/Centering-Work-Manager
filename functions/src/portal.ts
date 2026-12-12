import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https'
import { getFirestore } from 'firebase-admin/firestore'
import { requireMembership, requirePermission } from './authz.js'

export type PortalSection =
  | 'ownAttendance'
  | 'ownWageFoodPayments'
  | 'ownWeeklyBalance'
  | 'theirBuildings'
  | 'floorProgress'
  | 'bills'
  | 'receiptsOutstanding'
  | 'assignedBuildings'
  | 'submitAttendance'
  | 'submitAttendanceForSite'

const roleSections = {
  owner: ['theirBuildings', 'floorProgress', 'bills', 'receiptsOutstanding'],
  worker: ['ownAttendance', 'ownWageFoodPayments', 'ownWeeklyBalance', 'submitAttendance'],
  staff: ['assignedBuildings', 'submitAttendanceForSite'],
} as const

export async function buildPortal(request: CallableRequest, accountId: string) {
  const db = getFirestore()
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign-in is required.')
  const member = await requireMembership(request, accountId)
  if (member.role === 'admin') {
    throw new HttpsError('permission-denied', 'An active non-admin membership is required.')
  }
  if (typeof member.linkedEntityId !== 'string' && member.role !== 'staff') {
    throw new HttpsError('failed-precondition', 'This membership is not linked to its owner or worker record.')
  }
  if ((member.role === 'owner' || member.role === 'worker') && member.permissions?.[member.role === 'owner' ? 'theirBuildings' : 'ownAttendance'] === 'none') {
    throw new HttpsError('permission-denied', 'No portal sections are enabled for this membership.')
  }

  const allowed = roleSections[member.role as keyof typeof roleSections] ?? []
  const sections: Record<string, unknown> = {}
  for (const section of allowed) {
    const permission = member.permissions?.[section] ?? 'none'
    if (permission === 'none') continue
    await requirePermission(request, accountId, section, 'view')
    sections[section] = true
  }

  let records: Record<string, unknown>[] = []
  const entityId = member.linkedEntityId as string | undefined
  if (member.role === 'owner') {
    const [buildingsSnap, moldsSnap, transactionSnap] = await Promise.all([
      sections.theirBuildings || sections.floorProgress || sections.bills || sections.receiptsOutstanding
        ? db.collection(`accounts/${accountId}/buildings`).where('accountId', '==', accountId).where('deletedAt', '==', null).where('ownerId', '==', entityId).get()
        : Promise.resolve(undefined),
      sections.floorProgress || sections.bills || sections.receiptsOutstanding
        ? db.collection(`accounts/${accountId}/molds`).where('accountId', '==', accountId).where('deletedAt', '==', null).get()
        : Promise.resolve(undefined),
      sections.receiptsOutstanding
        ? db.collection(`accounts/${accountId}/syncedTransactions`).where('accountId', '==', accountId).where('deletedAt', '==', null).where('subCategory', '==', 'OwnerReceipt').get()
        : Promise.resolve(undefined),
    ])
    const buildingRows = buildingsSnap?.docs ?? []
    const buildingIds = new Set(buildingRows.map((building) => building.id))
    const relevantMolds = (moldsSnap?.docs ?? []).filter((mold) => buildingIds.has(String(mold.get('buildingId'))))
    records = [
      ...(sections.theirBuildings ? buildingRows.map((building) => ({
        kind: 'building', id: building.id,
        location: building.get('location'), status: building.get('status'),
        startDate: building.get('startDate'), endDate: building.get('endDate'),
      })) : []),
      ...(sections.floorProgress || sections.bills ? relevantMolds.map((mold) => {
        const data = mold.data()
        const hasBills = sections.bills === true
        return {
          kind: 'mold', id: mold.id, buildingId: data.buildingId, floorName: data.floorName,
          workStatus: sections.floorProgress ? data.workStatus : undefined,
          startDate: sections.floorProgress ? data.startDate : undefined,
          completedDate: sections.floorProgress ? data.completedDate : undefined,
          removedDate: sections.floorProgress ? data.removedDate : undefined,
          bill: hasBills ? data.bill : undefined,
          billAmount: hasBills ? data.billAmount : undefined,
          sqft: hasBills ? data.sqft : undefined,
          paymentStatus: hasBills ? data.paymentStatus : undefined,
        }
      }) : []),
    ]
    if (sections.receiptsOutstanding) {
      const receivedByMold = new Map<string, number>()
      for (const transaction of transactionSnap?.docs ?? []) {
        const moldId = transaction.get('moldId') as string | undefined
        if (moldId && relevantMolds.some((mold) => mold.id === moldId)) {
          receivedByMold.set(moldId, (receivedByMold.get(moldId) ?? 0) + Number(transaction.get('amount') || 0))
        }
      }
      records.push(...relevantMolds
        .filter((mold) => Number(mold.get('billAmount') || 0) > 0)
        .map((mold) => ({
          kind: 'receivable',
          id: mold.id,
          floorName: mold.get('floorName'),
          billed: Number(mold.get('billAmount') || 0),
          received: receivedByMold.get(mold.id) ?? 0,
          outstanding: Math.max(0, Number(mold.get('billAmount') || 0) - (receivedByMold.get(mold.id) ?? 0)),
        })))
    }
  } else if (member.role === 'worker') {
    const [workerSnap, attendanceSnap, transactionSnap] = await Promise.all([
      db.doc(`accounts/${accountId}/workers/${entityId}`).get(),
      sections.ownAttendance || sections.ownWeeklyBalance
        ? db.collection(`accounts/${accountId}/attendance`).where('accountId', '==', accountId).where('deletedAt', '==', null).where('workerId', '==', entityId).get()
        : Promise.resolve(undefined),
      sections.ownWageFoodPayments || sections.ownWeeklyBalance
        ? db.collection(`accounts/${accountId}/syncedTransactions`).where('accountId', '==', accountId).where('deletedAt', '==', null).where('workerId', '==', entityId).get()
        : Promise.resolve(undefined),
    ])
    const worker = workerSnap.data()
    if (!workerSnap.exists || worker?.deletedAt != null) throw new HttpsError('failed-precondition', 'Worker record is unavailable.')
    if (sections.ownAttendance || sections.ownWeeklyBalance) {
      records.push(...(attendanceSnap?.docs.map((row) => ({
        kind: 'attendance', id: row.id,
        date: row.get('date'), blocks: row.get('blocks'), dayFraction: row.get('dayFraction'),
      })) ?? []))
    }
    if (sections.ownWageFoodPayments || sections.ownWeeklyBalance) {
      records.push(...(transactionSnap?.docs.map((row) => ({
        kind: 'payment', id: row.id, date: row.get('date'), amount: row.get('amount'),
        direction: row.get('direction'), subCategory: row.get('subCategory'),
      })) ?? []))
    }
    if (sections.ownWeeklyBalance) {
      const workerData = worker!
      records.push({ kind: 'workerBalanceInputs', worker: {
        id: workerData.id,
        name: workerData.name,
        type: workerData.type,
        active: workerData.active,
        wageHistory: workerData.wageHistory,
        foodMode: workerData.foodMode,
        foodBreakfast: workerData.foodBreakfast,
        foodLunch: workerData.foodLunch,
        foodPerDay: workerData.foodPerDay,
        foodPerWeek: workerData.foodPerWeek,
        maxDaysPerWeek: workerData.maxDaysPerWeek,
        foodHistory: workerData.foodHistory,
      } })
      records.push({ kind: 'balanceSettings', weekStartsOn: (await db.doc(`accounts/${accountId}/settings/app`).get()).get('weekStartsOn') ?? 1 })
    }
    if (sections.submitAttendance) {
      const buildings = await db.collection(`accounts/${accountId}/buildings`).where('accountId', '==', accountId).where('deletedAt', '==', null).get()
      records.push(...buildings.docs.map((row) => ({
        kind: 'submissionBuildingOption', id: row.id, location: row.get('location'),
      })))
    }
  } else if (member.role === 'staff') {
    const assignments = Array.isArray(member.assignedBuildingIds) ? member.assignedBuildingIds as string[] : []
    if (sections.assignedBuildings || sections.submitAttendanceForSite) {
      const buildingsSnap = await db.collection(`accounts/${accountId}/buildings`).where('accountId', '==', accountId).where('deletedAt', '==', null).get()
      records = buildingsSnap.docs.filter((row) => assignments.includes(row.id) && sections.assignedBuildings).map((row) => ({
        kind: 'building', id: row.id,
        location: row.get('location'), status: row.get('status'),
      }))
    }
    if (sections.submitAttendanceForSite) {
      const buildingsSnap = await db.collection(`accounts/${accountId}/buildings`).where('accountId', '==', accountId).where('deletedAt', '==', null).get()
      records.push(...buildingsSnap.docs.filter((row) => assignments.includes(row.id)).map((row) => ({
        kind: 'submissionBuildingOption', id: row.id, location: row.get('location'),
      })))
      const workers = await db.collection(`accounts/${accountId}/workers`).where('accountId', '==', accountId).where('deletedAt', '==', null).where('active', '==', true).get()
      records.push(...workers.docs.map((row) => ({ kind: 'workerOption', id: row.id, name: row.get('name') })))
    }
  }

  return { accountId, role: member.role, sections, records }
}
