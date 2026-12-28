import { where, type DocumentSnapshot } from 'firebase/firestore'
import { uuid } from './ids'
import { todayISO } from './dates'
import { withWage } from './compute/wage'
import { billTotals } from './compute/bill'
import type { Attendance, Building, CategoryMap, FinanceSubcategoryValue, Mold, OtherExpenseType, Owner, Settings, SettlementStatus, SubCategory, SyncedTransaction, TransactionAlias, Worker, FoodEntry as FoodHistEntry } from './types'
import { DEFAULTS, DEFAULT_SHIFT_BLOCKS, normalizeCategoryName } from './constants'
import { listDomain, listDeletedFinanceTransactionIds, listDomainPage, saveSettings, softDeleteDomain, softDeleteAttendanceWithBlocks, writeAttendanceWithBlocks, writeDomain, writeDomainBatch, getDomain, getAccountSettings } from './firestoreData'
import type { DomainCollection } from './firestoreTypes'
import { splitAdvanceAmount, splitAssignedTotal, splitGroupAllocationTotal, validateSplitAllocations, type FloorSplitAllocation } from './paymentSplit'
import { moldOutstanding } from './compute/profit'
import { buildingDatesFromMolds, buildingStatusFromMolds, moldPaymentStatusFromAmounts, moldStatusFromDates, moldStatusWithPayment, validateMoldDates } from './lifecycle'
import { withSyncStage } from './syncError'

const currentSettings = async (): Promise<Settings> => (await getAccountSettings<Settings>()) ?? {
  id: 'app', shiftBlocks: DEFAULT_SHIFT_BLOCKS, defaultFoodBreakfast: DEFAULTS.foodBreakfast, defaultFoodLunch: DEFAULTS.foodLunch,
  defaultFoodPerDay: DEFAULTS.foodPerDay, defaultFoodPerWeek: DEFAULTS.foodPerWeek,
  defaultMaxDaysPerWeek: DEFAULTS.maxDaysPerWeek, collectAlertDays: DEFAULTS.collectAlertDays,
  weekStartsOn: DEFAULTS.weekStartsOn, financeImportTag: 'construction', appLock: { enabled: false }, updatedAt: Date.now(),
}
const create = (name: DomainCollection, id: string, value: object) => writeDomain(name, id, value, { create: true })
const update = (name: DomainCollection, id: string, value: object) => writeDomain(name, id, value)
const activeRows = <T>(name: DomainCollection) => listDomain<T>(name)
const read = <T>(name: DomainCollection, id: string) => getDomain<T>(name, id)

async function reconcileBuilding(buildingId: string): Promise<void> {
  const [building, molds, transactions, attendance] = await Promise.all([
    read<Building>('buildings', buildingId),
    listDomain<Mold>('molds', [where('buildingId', '==', buildingId)]),
    listDomain<SyncedTransaction>('syncedTransactions', [where('buildingId', '==', buildingId)]),
    listDomain<Attendance>('attendance', [where('buildingId', '==', buildingId)]),
  ])
  if (!building) return
  const assignedSettledReceipts = transactions.filter((txn) => txn.subCategory === 'OwnerReceipt' && txn.assignmentStatus === 'assigned' && (txn.status == null || txn.status === 'confirmed') && !txn.locallyDeleted)
  const updatedMolds = molds.map((mold) => {
    const moldAttendance = attendance.filter((entry) => entry.moldId === mold.id)
    const attendanceStart = moldAttendance.map((entry) => entry.date).filter(Boolean).sort()[0]
    const startDate = mold.startDate ?? attendanceStart
    const received = assignedSettledReceipts.filter((txn) => txn.moldId === mold.id).reduce((sum, txn) => sum + txn.amount, 0)
    const paymentStatus = moldPaymentStatusFromAmounts(mold.billAmount, received)
    const workStatus = paymentStatus === 'Paid' ? 'Cleared' : moldStatusFromDates(startDate, mold.completedDate, mold.removedDate, moldAttendance.length > 0)
    return { ...mold, startDate, paymentStatus, workStatus }
  })
  for (const mold of updatedMolds) {
    const original = molds.find((row) => row.id === mold.id)!
    if (original.paymentStatus !== mold.paymentStatus || original.workStatus !== mold.workStatus || original.startDate !== mold.startDate) {
      await update('molds', mold.id, { paymentStatus: mold.paymentStatus, workStatus: mold.workStatus, startDate: mold.startDate })
    }
  }
  const billedMolds = updatedMolds.filter((mold) => (mold.billAmount ?? 0) > 0)
  const allPaid = billedMolds.length > 0 && billedMolds.every((mold) => mold.paymentStatus === 'Paid')
  const nextStatus = allPaid && (building.status === 'Completed' || building.status === 'Cleared' || building.status === 'Closed')
    ? 'Cleared'
    : building.status === 'Cleared' && !allPaid
      ? buildingStatusFromMolds(updatedMolds, 'In Progress')
      : buildingStatusFromMolds(updatedMolds, building.status)
  const isCleared = nextStatus === 'Cleared'
  const lastReceipt = isCleared ? assignedSettledReceipts.map((txn) => txn.date).filter(Boolean).sort().at(-1) : undefined
  const dates = buildingDatesFromMolds(
    updatedMolds,
    isCleared ? {} : building,
    lastReceipt,
  )

  const patch: Partial<Building> = {}
  if (building.status !== nextStatus) patch.status = nextStatus
  if (building.startDate !== dates.startDate) patch.startDate = dates.startDate
  if (building.endDate !== dates.endDate) patch.endDate = dates.endDate
  if (isCleared) {
    if (building.startDateOverride) patch.startDateOverride = undefined
    if (building.endDateOverride) patch.endDateOverride = undefined
  }
  if (Object.keys(patch).length) await update('buildings', buildingId, patch)
}

export async function reconcileAllBuildings(): Promise<void> {
  const buildings = await listDomain<Building>('buildings')
  for (const building of buildings) await reconcileBuilding(building.id)
}

export async function createBuilding(data: Partial<Building> = {}): Promise<string> {
  const id = data.id ?? uuid(); await create('buildings', id, { status: 'Yet to Start', ...data, id }); await reconcileBuilding(id); return id
}
export async function updateBuilding(id: string, patch: Partial<Building>): Promise<void> {
  await update('buildings', id, patch)
  if ('status' in patch || 'startDateOverride' in patch || 'endDateOverride' in patch) await reconcileBuilding(id)
}
export async function deleteBuilding(id: string): Promise<void> {
  const [molds, attendance] = await Promise.all([listDomain<Mold>('molds', [where('buildingId', '==', id)]), listDomain<Attendance>('attendance', [where('buildingId', '==', id)])])
  await writeDomainBatch([], [], [...molds.map(x => ({ collection: 'molds' as const, id: x.id })), ...attendance.map(x => ({ collection: 'attendance' as const, id: x.id, attendance: { workerId: x.workerId, date: x.date, blocks: x.blocks } })), { collection: 'buildings', id }])
}
export async function nextMoldOrder(buildingId: string): Promise<number> { return (await listDomain<Mold>('molds', [where('buildingId', '==', buildingId)])).reduce((m,x)=>Math.max(m,x.order),0)+1 }
export async function createMold(data: Partial<Mold> & { buildingId: string; floorName: string }): Promise<string> {
  const id=data.id??uuid(), order=data.order??await nextMoldOrder(data.buildingId); await create('molds',id,{workStatus:'Not Started',paymentStatus:'Not Billed',...data,id,order,floorName:data.floorName.trim()}); await reconcileBuilding(data.buildingId); return id
}
export async function updateMold(id: string, patch: Partial<Mold>): Promise<void> {
  const existing = await read<Mold>('molds', id)
  if (!existing) return
  const next = { ...existing, ...patch }
  if ('workStatus' in patch && patch.workStatus === 'Completed' && !next.completedDate) throw new Error('Set a cast date before marking the floor Completed.')
  if ('workStatus' in patch && patch.workStatus === 'Material Removed' && !next.removedDate) throw new Error('Set a removal date before marking the floor Material Removed.')
  const validation = validateMoldDates(next)
  if (validation) throw new Error(validation)
  const savedPatch = { ...patch }
  if ('billAmount' in patch) {
    const receipts = (await listDomain<SyncedTransaction>('syncedTransactions', [where('moldId', '==', id)]))
      .filter((txn) => txn.assignmentStatus === 'assigned' && (txn.status == null || txn.status === 'confirmed') && txn.subCategory === 'OwnerReceipt')
      .reduce((sum, txn) => sum + txn.amount, 0)
    const paymentStatus = moldPaymentStatusFromAmounts(next.billAmount, receipts)
    savedPatch.paymentStatus = paymentStatus
    savedPatch.workStatus = moldStatusWithPayment(next, false, paymentStatus)
  } else if ('startDate' in patch || 'completedDate' in patch || 'removedDate' in patch) {
    savedPatch.workStatus = moldStatusWithPayment(next, false, next.paymentStatus)
  }
  await update('molds', id, savedPatch)
  await reconcileBuilding(next.buildingId)
}
export async function saveMoldBill(id: string, bill: NonNullable<Mold['bill']>): Promise<void> {
  const t=billTotals(bill); await updateMold(id,{bill:{...bill,updatedAt:Date.now()},billAmount:t.total>0?Math.round(t.total):undefined,sqft:t.sqft>0?t.sqft:undefined})
}
export async function deleteMold(id: string): Promise<void> {
  const mold = await read<Mold>('molds', id)
  const attendance=await listDomain<Attendance>('attendance',[where('moldId','==',id)])
  // Intentionally keep attendance records and only clear mold linkage so markers remain visible.
  await writeDomainBatch([],attendance.map(a=>({collection:'attendance' as const,id:a.id,data:{moldId:null}})),[{collection:'molds',id}])
  if (mold) await reconcileBuilding(mold.buildingId)
}
export async function createWorker(data: Partial<Worker> & {name:string;dailyWage?:number;effectiveFrom?:string}):Promise<string>{
  const id=data.id??uuid(),s=await currentSettings(),{dailyWage,effectiveFrom,wageHistory,...rest}=data
  const history=wageHistory?.length?[...wageHistory].sort((a,b)=>a.effectiveFrom.localeCompare(b.effectiveFrom)):[{effectiveFrom:effectiveFrom||todayISO(),dailyWage:dailyWage??0}]
  await create('workers',id,{type:'Helper',active:true,foodMode:'meal',foodBreakfast:s.defaultFoodBreakfast,foodLunch:s.defaultFoodLunch,foodPerDay:s.defaultFoodPerDay,foodPerWeek:s.defaultFoodPerWeek,maxDaysPerWeek:s.defaultMaxDaysPerWeek,...rest,wageHistory,id,name:data.name.trim()});return id
}
export async function updateWorker(id:string,patch:Partial<Worker>):Promise<void>{await update('workers',id,patch)}
export async function setWorkersActive(ids:string[],active:boolean):Promise<void>{for(let offset=0;offset<ids.length;offset+=400)await writeDomainBatch([],ids.slice(offset,offset+400).map(id=>({collection:'workers' as const,id,data:{active}})))}
export async function setWorkerWage(id:string,dailyWage:number,effectiveFrom:string=todayISO()):Promise<void>{const w=await read<Worker>('workers',id);if(w)await update('workers',id,{wageHistory:withWage(w,dailyWage,effectiveFrom)})}
export async function editWorkerWage(id:string,originalEffectiveFrom:string,dailyWage:number,effectiveFrom:string):Promise<void>{const w=await read<Worker>('workers',id);if(w)await update('workers',id,{wageHistory:withWage({...w,wageHistory:(w.wageHistory??[]).filter(e=>e.effectiveFrom!==originalEffectiveFrom)},dailyWage,effectiveFrom)})}
export async function removeWorkerWage(id:string,effectiveFrom:string):Promise<void>{const w=await read<Worker>('workers',id);if(w)await update('workers',id,{wageHistory:(w.wageHistory??[]).filter(e=>e.effectiveFrom!==effectiveFrom)})}
function withFood(worker:{foodHistory?:FoodHistEntry[]},entry:FoodHistEntry):FoodHistEntry[]{const hist=[...(worker.foodHistory??[])],idx=hist.findIndex(e=>e.effectiveFrom===entry.effectiveFrom);if(idx>=0)hist[idx]=entry;else hist.push(entry);return hist.sort((a,b)=>a.effectiveFrom.localeCompare(b.effectiveFrom))}
export async function setWorkerFoodAmount(id:string,entry:FoodHistEntry):Promise<void>{const w=await read<Worker>('workers',id);if(w)await update('workers',id,{foodHistory:withFood(w,entry)})}
export async function editWorkerFoodAmount(id:string,originalEffectiveFrom:string,entry:FoodHistEntry):Promise<void>{const w=await read<Worker>('workers',id);if(w)await update('workers',id,{foodHistory:withFood({...w,foodHistory:(w.foodHistory??[]).filter(e=>e.effectiveFrom!==originalEffectiveFrom)},entry)})}
export async function removeWorkerFoodAmount(id:string,effectiveFrom:string):Promise<void>{const w=await read<Worker>('workers',id);if(w)await update('workers',id,{foodHistory:(w.foodHistory??[]).filter(e=>e.effectiveFrom!==effectiveFrom)})}
export async function deleteWorker(id:string):Promise<void>{await softDeleteDomain('workers',id)}
export async function quickCreateWorker(name:string):Promise<string>{return createWorker({name})}
export async function createOwner(data:Partial<Owner>&{name:string}):Promise<string>{const id=data.id??uuid();await create('owners',id,{...data,id,name:data.name.trim()});return id}
export async function updateOwner(id:string,patch:Partial<Owner>):Promise<void>{await update('owners',id,patch)}
export async function deleteOwner(id:string):Promise<void>{await softDeleteDomain('owners',id)}
export async function quickCreateOwner(name:string):Promise<string>{return createOwner({name})}
export async function blocksTakenOnDay(workerId:string,date:string,excludeId?:string):Promise<Set<number>>{const rows=await listDomain<Attendance>('attendance',[where('workerId','==',workerId),where('date','==',date)]);return new Set(rows.filter(a=>a.id!==excludeId).flatMap(a=>a.blocks))}
async function assertNoBlockClash(workerId:string,date:string,blocks:number[],excludeId?:string):Promise<void>{const taken=await blocksTakenOnDay(workerId,date,excludeId),clash=blocks.filter(b=>taken.has(b));if(clash.length)throw new Error(`Block ${clash.join(', ')} already recorded for this worker on ${date}. Each block can only be worked once a day.`)}
export async function createAttendance(data:Partial<Attendance>&{workerId:string;buildingId:string;date:string}):Promise<string>{const id=data.id??uuid(),blocks=data.blocks??[];await assertNoBlockClash(data.workerId,data.date,blocks);await writeAttendanceWithBlocks(id,{blocks:[],dayFraction:0,...data,id},blocks);await reconcileBuilding(data.buildingId);return id}
export async function updateAttendance(id:string,patch:Partial<Attendance>):Promise<void>{const old=await read<Attendance>('attendance',id);if(!old)return;const workerId=patch.workerId??old.workerId,date=patch.date??old.date,blocks=patch.blocks??old.blocks;await assertNoBlockClash(workerId,date,blocks,id);await writeAttendanceWithBlocks(id,{...old,...patch,workerId,date,id},blocks,old);await reconcileBuilding(patch.buildingId??old.buildingId)}
export async function deleteAttendance(id:string):Promise<void>{const a=await read<Attendance>('attendance',id);if(a){await softDeleteAttendanceWithBlocks(id,a.workerId,a.date,a.blocks);await reconcileBuilding(a.buildingId)}}
export async function createOtherExpenseType(name:string):Promise<string>{const normalized=name.trim().toLowerCase(),existing=(await activeRows<OtherExpenseType>('otherExpenseTypes')).find(t=>t.name.toLowerCase()===normalized);if(existing)return existing.id;const id=uuid();await create('otherExpenseTypes',id,{id,name:name.trim()});return id}
export async function removeOtherExpenseType(id:string):Promise<void>{await softDeleteDomain('otherExpenseTypes',id)}
export async function setCategoryMap(sourceName:string,type:SubCategory):Promise<void>{const norm=normalizeCategoryName(sourceName),items=await activeRows<CategoryMap>('categoryMap'),existing=items.find(c=>c.kind!=='financeCategory'&&normalizeCategoryName(c.sourceName)===norm);if(existing)await update('categoryMap',existing.id,{type,sourceName});else{const id=uuid();await create('categoryMap',id,{id,sourceName,type,kind:'legacySubcategory'})}}
export async function setFinanceCategoryMap(sourceName:string,type:SubCategory):Promise<void>{const norm=normalizeCategoryName(sourceName),items=await activeRows<CategoryMap>('categoryMap'),existing=items.find(c=>c.kind==='financeCategory'&&normalizeCategoryName(c.sourceName)===norm);if(existing)await update('categoryMap',existing.id,{type,sourceName,kind:'financeCategory'});else{const id=uuid();await create('categoryMap',id,{id,sourceName,type,kind:'financeCategory'})}}
export async function getCategoryMap(sourceName:string):Promise<SubCategory|undefined>{const norm=normalizeCategoryName(sourceName);return (await activeRows<CategoryMap>('categoryMap')).find(c=>c.kind!=='financeCategory'&&normalizeCategoryName(c.sourceName)===norm)?.type}
export async function getFinanceCategoryMap(sourceName:string):Promise<SubCategory|undefined>{const norm=normalizeCategoryName(sourceName);return (await activeRows<CategoryMap>('categoryMap')).find(c=>c.kind==='financeCategory'&&normalizeCategoryName(c.sourceName)===norm)?.type}
export async function setFinanceSubcategoryValue(constructionCategory:SubCategory,value:string):Promise<void>{const normalized=normalizeCategoryName(value),items=await activeRows<FinanceSubcategoryValue>('financeSubcategoryValues'),existing=items.find(x=>x.constructionCategory===constructionCategory&&normalizeCategoryName(x.value)===normalized);if(!value.trim())return;if(!existing){const id=uuid();await create('financeSubcategoryValues',id,{id,constructionCategory,value:value.trim()})}}
export async function removeFinanceSubcategoryValue(id:string):Promise<void>{await softDeleteDomain('financeSubcategoryValues',id)}
export async function setTransactionAlias(alias:Omit<TransactionAlias,'id'|'accountId'>):Promise<void>{const items=await activeRows<TransactionAlias>('transactionAliases'),existing=items.find(x=>x.financeCategory===alias.financeCategory&&x.financeSubcategory===alias.financeSubcategory&&x.constructionCategory===alias.constructionCategory&&x.targetType===alias.targetType&&x.targetId===alias.targetId);if(existing)await update('transactionAliases',existing.id,alias);else{const id=uuid();await create('transactionAliases',id,{...alias,id})}}
export async function removeTransactionAlias(id:string):Promise<void>{await softDeleteDomain('transactionAliases',id)}
export async function deleteFinanceTransaction(id:string):Promise<void>{const txn=await read<SyncedTransaction>('syncedTransactions',id);if(!txn) return;if(txn.splitGroupId){await deleteOwnerPaymentSplitGroup(txn.splitGroupId);return}if(txn.mergedBankTxnId||txn.originatedInApp)throw new Error('Resolve the linked payment before deleting it.');if(txn.source==='financeImport')await update('syncedTransactions',id,{locallyDeleted:true});else await softDeleteDomain('syncedTransactions',id);if(txn.subCategory==='OwnerReceipt'&&txn.buildingId)await reconcileBuilding(txn.buildingId)}
export async function updateCompletedTransaction(id: string, values: Pick<SyncedTransaction, 'date' | 'amount' | 'description'>): Promise<void> {
  const txn = await read<SyncedTransaction>('syncedTransactions', id)
  if (!txn || txn.locallyDeleted || txn.assignmentStatus !== 'assigned' || (txn.status != null && txn.status !== 'confirmed')) throw new Error('This payment is no longer available to edit.')
  if (!Number.isFinite(values.amount) || values.amount <= 0) throw new Error('Enter an amount greater than zero.')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(values.date) || new Date(`${values.date}T00:00:00.000Z`).toISOString().slice(0, 10) !== values.date) throw new Error('Enter a valid payment date.')
  if (txn.mergedBankTxnId || txn.originatedInApp) throw new Error('Resolve the linked payment before editing it.')
  const description = values.description?.trim() ?? ''
  await update('syncedTransactions', id, {
    date: values.date,
    amount: values.amount,
    description: description || undefined,
    ...(txn.source === 'financeImport' ? { dateOverride: values.date, amountOverride: values.amount, descriptionOverride: description } : {}),
  })
  if (txn.subCategory === 'OwnerReceipt' && txn.buildingId) await reconcileBuilding(txn.buildingId)
}
export interface CompletedPaymentUpdate {
  date: string
  amount: number
  description?: string
  subCategory: string
  workerId?: string
  buildingId?: string
  moldId?: string
  materialDescription?: string
  otherExpenseType?: string
}
export async function reassignCompletedTransaction(id: string, values: CompletedPaymentUpdate): Promise<void> {
  const txn = await read<SyncedTransaction>('syncedTransactions', id)
  if (!txn || txn.locallyDeleted || txn.assignmentStatus !== 'assigned' || (txn.status != null && txn.status !== 'confirmed')) throw new Error('This payment is no longer available to edit.')
  if (txn.splitGroupId) throw new Error('Edit split payments from the split-group editor.')
  if (txn.mergedBankTxnId || txn.originatedInApp) throw new Error('Resolve the linked payment before editing it.')
  if (!Number.isFinite(values.amount) || values.amount <= 0) throw new Error('Enter an amount greater than zero.')
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(values.date) || new Date(`${values.date}T00:00:00.000Z`).toISOString().slice(0, 10) !== values.date) throw new Error('Enter a valid payment date.')
  if (values.subCategory === 'OwnerReceipt') {
    if (!values.buildingId || !values.moldId) throw new Error('Choose a building and floor for owner payments.')
    const [building, mold] = await Promise.all([read<Building>('buildings', values.buildingId), read<Mold>('molds', values.moldId)])
    if (!building || !mold || mold.buildingId !== building.id) throw new Error('Choose a floor that belongs to the selected building.')
  } else if (['Wage', 'Advance', 'Food'].includes(values.subCategory) && !values.workerId) {
    throw new Error('Choose a worker for this payment category.')
  }
  const description = values.description?.trim() ?? ''
  await update('syncedTransactions', id, {
    date: values.date, amount: values.amount, subCategory: values.subCategory,
    direction: values.subCategory === 'OwnerReceipt' ? 'credit' : 'debit',
    txnType: values.subCategory === 'OwnerReceipt' ? 'credit' : 'debit',
    assignmentStatus: 'assigned', buildingId: values.buildingId ?? null, moldId: values.moldId ?? null,
    workerId: values.workerId ?? null, materialDescription: values.materialDescription?.trim() || null,
    otherExpenseType: values.otherExpenseType ?? null, description: description || undefined,
    ...(txn.source === 'financeImport' ? { dateOverride: values.date, amountOverride: values.amount, descriptionOverride: description } : {}),
  })
  const buildings = new Set([txn.buildingId, values.buildingId].filter((value): value is string => !!value))
  for (const buildingId of buildings) await reconcileBuilding(buildingId)
}

export async function allocateOwnerPaymentSplits(sourceId: string, allocations: FloorSplitAllocation[], options: { explicitAdvance?: boolean; replaceExisting?: boolean } = {}): Promise<{ remaining: number; groupId: string }> {
  const source = await read<SyncedTransaction>('syncedTransactions', sourceId)
  if (!source || source.subCategory !== 'OwnerReceipt' || source.status === 'failed' || source.status === 'duplicate' || source.locallyDeleted) throw new Error('Owner payment source is not available for splitting.')
  if (!allocations.length && !options.explicitAdvance) throw new Error('Add a floor allocation or explicitly record the payment as an advance.')
  validateSplitAllocations(source.amount, allocations, options.explicitAdvance)
  const targets = await Promise.all(allocations.map(async (allocation) => {
    const [building, mold] = await Promise.all([read<Building>('buildings', allocation.buildingId), read<Mold>('molds', allocation.moldId)])
    if (!building || !mold || mold.buildingId !== building.id) throw new Error('Selected floor does not belong to the selected building.')
    return { allocation, building, mold }
  }))
  const targetKeys = targets.map(({ building, mold }) => `${building.id}:${mold.id}`)
  if (new Set(targetKeys).size !== targetKeys.length) throw new Error('Each floor can only appear once in a split.')
  const transactions = await getFinanceTransactions()
  const groupId = source.splitGroupId ?? uuid()
  if (source.splitGroupId && source.splitRole !== 'source') throw new Error('Only the payment source can be used to update split allocations.')
  const priorChildren = transactions.filter((row) => row.splitGroupId === groupId && row.splitRole === 'child')
  const assignedBefore = splitAssignedTotal(priorChildren.map((row) => ({ amount: row.amount })))
  const updatedChildIds = new Set(targets.map(({ building, mold }) => priorChildren.find((row) => row.buildingId === building.id && row.moldId === mold.id)?.id).filter((id): id is string => !!id))
  const deletedChildren = options.replaceExisting ? priorChildren.filter((child) => !updatedChildIds.has(child.id)) : []
  const unchangedTotal = priorChildren.filter((child) => !updatedChildIds.has(child.id) && !deletedChildren.some((deleted) => deleted.id === child.id)).reduce((sum, child) => sum + child.amount, 0)
  if (splitGroupAllocationTotal([{ amount: unchangedTotal }], allocations) > source.amount) throw new Error('Assigned amounts cannot exceed the remaining payment amount.')
  const childWrites: { collection: 'syncedTransactions'; id: string; data: SyncedTransaction }[] = []
  const childUpdates: { collection: 'syncedTransactions'; id: string; data: object }[] = []
  const childDeletes = deletedChildren.map((child) => ({ collection: 'syncedTransactions' as const, id: child.id }))
  const reconciledBuildings = new Set<string>()
  for (const child of [...priorChildren, ...targets.map(({ building }) => ({ buildingId: building.id }))]) if (child.buildingId) reconciledBuildings.add(child.buildingId)
  let nextAssigned = assignedBefore - deletedChildren.reduce((sum, child) => sum + child.amount, 0)
  for (const { allocation, building, mold } of targets) {
    const existingChild = priorChildren.find((row) => row.buildingId === building.id && row.moldId === mold.id)
    const receipts = transactions.filter((row) => row.id !== source.id && row.subCategory === 'OwnerReceipt' && row.assignmentStatus === 'assigned' && (row.status == null || row.status === 'confirmed') && !row.locallyDeleted && row.moldId === mold.id && row.splitGroupId !== groupId && row.id !== existingChild?.id)
    const trustedOutstanding = moldOutstanding(mold, receipts)
    if (allocation.amount > trustedOutstanding) throw new Error(`Allocation for ${mold.floorName} exceeds its current outstanding balance.`)
    const remainingBefore = source.amount - nextAssigned + (existingChild?.amount ?? 0)
    if (allocation.amount > remainingBefore) throw new Error('Assigned amounts cannot exceed the remaining payment amount.')
    const childId = existingChild?.id ?? uuid(), timestamp = Date.now()
    const child: SyncedTransaction = {
      ...source, id: childId, splitGroupId: groupId, splitSourceId: source.id, splitRole: 'child', splitAdvanceAmount: 0,
      amount: allocation.amount, amountOverride: undefined, dateOverride: undefined, descriptionOverride: undefined,
      buildingId: building.id, moldId: mold.id, assignmentStatus: 'assigned', status: source.status ?? 'confirmed',
      direction: 'credit', txnType: 'credit', firstSeenAt: existingChild?.firstSeenAt ?? timestamp, updatedAt: timestamp, lastSeenAmount: allocation.amount,
    }
    nextAssigned = nextAssigned - (existingChild?.amount ?? 0) + child.amount
    if (existingChild) childUpdates.push({ collection: 'syncedTransactions', id: childId, data: child })
    else childWrites.push({ collection: 'syncedTransactions', id: childId, data: child })
    reconciledBuildings.add(building.id)
  }
  const remaining = source.amount - nextAssigned
  const advanceAmount = splitAdvanceAmount(source.amount, [{ amount: nextAssigned }], options.explicitAdvance ?? false)
  const sourcePatch: Record<string, unknown> = {
    splitGroupId: groupId, splitRole: 'source' as const, splitTotalAssigned: nextAssigned, splitRemainingAmount: remaining,
    splitAdvanceAmount: advanceAmount,
    assignmentStatus: remaining <= advanceAmount ? 'assigned' as const : source.source === 'financeImport' || source.assignmentStatus === 'needsReview' ? 'needsReview' as const : 'unassigned' as const,
    buildingId: null, moldId: null,
  }
  if (options.replaceExisting && source.source !== 'financeImport' && !options.explicitAdvance) sourcePatch.splitAdvanceAmount = 0
  if (childWrites.length + childUpdates.length + childDeletes.length + 1 > 500) throw new Error('A single payment cannot be split across more than 499 floors.')
  await writeDomainBatch(childWrites, [{ collection: 'syncedTransactions', id: source.id, data: sourcePatch }, ...childUpdates], childDeletes)
  for (const id of reconciledBuildings) await reconcileBuilding(id)
  return { remaining, groupId }
}

export async function updateOwnerPaymentSplitSource(sourceId: string, input: { amount: number; date: string; description?: string }): Promise<void> {
  const source = await read<SyncedTransaction>('syncedTransactions', sourceId)
  if (!source || source.source !== 'manualCash' || source.splitRole !== 'source' || source.subCategory !== 'OwnerReceipt') throw new Error('Manual owner payment source is not available for editing.')
  if (!Number.isFinite(input.amount) || input.amount <= 0) throw new Error('Enter an amount greater than zero.')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || new Date(`${input.date}T00:00:00.000Z`).toISOString().slice(0, 10) !== input.date) throw new Error('Enter a valid payment date.')
  const children = (await getFinanceTransactions()).filter((row) => row.splitGroupId === source.splitGroupId && row.splitRole === 'child')
  const assigned = splitAssignedTotal(children.map((child) => ({ amount: child.amount })))
  if (assigned > input.amount) throw new Error('The payment total cannot be lower than its existing floor allocations.')
  await update('syncedTransactions', sourceId, {
    amount: input.amount,
    lastSeenAmount: input.amount,
    date: input.date,
    description: input.description?.trim() || undefined,
    splitRemainingAmount: input.amount - assigned,
    splitAdvanceAmount: Math.min(source.splitAdvanceAmount ?? 0, input.amount - assigned),
  })
}

export async function deleteOwnerPaymentSplitGroup(groupId: string): Promise<void> {
  const transactions = await getFinanceTransactions()
  const source = transactions.find((row) => row.splitGroupId === groupId && row.splitRole === 'source')
  const children = transactions.filter((row) => row.splitGroupId === groupId && row.splitRole === 'child')
  if (!source && !children.length) return
  if (source?.mergedBankTxnId || source?.originatedInApp || children.some((child) => child.mergedBankTxnId || child.originatedInApp)) throw new Error('Resolve linked payments before deleting this split group.')
  if (children.length > 499) throw new Error('This split group is too large to delete atomically.')
  const affectedBuildings = new Set(children.map((child) => child.buildingId).filter((value): value is string => !!value))
  const deletes = children.map((child) => ({ collection: 'syncedTransactions' as const, id: child.id }))
  const updates = source ? [{ collection: 'syncedTransactions' as const, id: source.id, data: {
    splitGroupId: undefined, splitRole: undefined, splitTotalAssigned: undefined, splitRemainingAmount: undefined, splitAdvanceAmount: undefined,
    assignmentStatus: source.source === 'financeImport' ? 'unassigned' as const : 'unassigned' as const,
    buildingId: null, moldId: null, locallyDeleted: source.source === 'financeImport' ? source.locallyDeleted : undefined,
  } }] : []
  if (deletes.length || updates.length) await writeDomainBatch([], updates, deletes)
  for (const buildingId of affectedBuildings) await reconcileBuilding(buildingId)
}

export async function deleteFinanceTransactions(ids: string[]): Promise<void> {
  const uniqueIds = [...new Set(ids)]
  const selected = await Promise.all(uniqueIds.map((id) => read<SyncedTransaction>('syncedTransactions', id)))
  const groups = new Set(selected.flatMap((txn) => txn?.splitGroupId ? [txn.splitGroupId] : []))
  const groupedIds = new Set(selected.flatMap((txn) => txn?.splitGroupId ? [txn.id] : []))
  for (const groupId of groups) await deleteOwnerPaymentSplitGroup(groupId)
  for (const txn of selected) {
    if (!txn || groupedIds.has(txn.id)) continue
    await deleteFinanceTransaction(txn.id)
  }
}
export async function createInAppPayment(input: Omit<SyncedTransaction, 'id' | 'accountId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'deletedAt' | 'deletedBy' | 'firstSeenAt' | 'lastSeenAmount'>): Promise<string> {
  const id = uuid(), timestamp = Date.now()
  await create('syncedTransactions', id, { ...input, id, firstSeenAt: timestamp, updatedAt: timestamp, lastSeenAmount: input.amount })
  if (input.buildingId && input.subCategory === 'OwnerReceipt' && input.status !== 'provisional' && input.status !== 'failed' && input.status !== 'duplicate') await reconcileBuilding(input.buildingId)
  return id
}
export async function createFinancePayment(input: Omit<SyncedTransaction, 'id' | 'accountId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'deletedAt' | 'deletedBy' | 'firstSeenAt' | 'lastSeenAmount'>): Promise<string> {
  return createInAppPayment(input)
}
export async function updateSettlementStatus(id: string, status: SettlementStatus): Promise<void> { const txn=await read<SyncedTransaction>('syncedTransactions',id); await update('syncedTransactions', id, { status }); if(txn?.buildingId && txn.subCategory === 'OwnerReceipt') await reconcileBuilding(txn.buildingId) }
export async function updateWorkerVpa(id: string, values: Pick<Worker, 'vpa' | 'payeeName' | 'bankLabel'>): Promise<void> { await updateWorker(id, values) }
export async function reconcileFinanceTransactions(rows: SyncedTransaction[], mergedPaymentIds: string[] = []): Promise<void> {
  const existingRows = await getFinanceTransactions()
  const existing = new Set(existingRows.map((row) => row.id))
  const creates = rows.filter((row) => !existing.has(row.id)).map((row) => ({ collection: 'syncedTransactions' as const, id: row.id, data: row }))
  const updates = rows.filter((row) => existing.has(row.id)).map((row) => ({ collection: 'syncedTransactions' as const, id: row.id, data: row }))
  const paymentUpdates = mergedPaymentIds.filter((id) => existing.has(id)).map((id) => ({ collection: 'syncedTransactions' as const, id, data: { mergedBankTxnId: rows.find((row) => row.originatedInApp === id)?.id } }))
  await writeDomainBatch(creates, [...updates, ...paymentUpdates])
  const changedIds = new Set([...rows.map((row) => row.id), ...mergedPaymentIds])
  const buildingIds = new Set([
    ...existingRows.filter((row) => changedIds.has(row.id) && row.subCategory === 'OwnerReceipt' && row.assignmentStatus === 'assigned').map((row) => row.buildingId),
    ...rows.filter((row) => row.subCategory === 'OwnerReceipt' && row.assignmentStatus === 'assigned').map((row) => row.buildingId),
  ].filter((id): id is string => !!id))
  for (const buildingId of buildingIds) await reconcileBuilding(buildingId)
}
export async function markFinanceDuplicateResolved(bankId: string, paymentId: string, outcome: 'duplicate' | 'separate'): Promise<void> {
  const rows = await getFinanceTransactions()
  const bank = rows.find((row) => row.id === bankId)
  const linkedPaymentId = paymentId || bank?.originatedInApp
  if (outcome === 'duplicate') {
    if (!linkedPaymentId) throw new Error('Select the in-app payment that is a duplicate.')
    const payment = rows.find((row) => row.id === linkedPaymentId)
    if (!bank || !payment || !matchesPaymentPair(bank, payment)) throw new Error('The selected payment no longer matches this imported transaction.')
    if (payment.status !== 'confirmed') throw new Error('Only a confirmed payment can be marked as a duplicate.')
    if (bank.reconciliationCandidateIds?.length && !bank.reconciliationCandidateIds.includes(linkedPaymentId)) throw new Error('The selected payment is not a current reconciliation candidate.')
    await writeDomainBatch([], [{ collection: 'syncedTransactions', id: linkedPaymentId, data: { mergedBankTxnId: bankId } }, { collection: 'syncedTransactions', id: bankId, data: { status: 'duplicate', assignmentStatus: 'assigned', originatedInApp: linkedPaymentId, reconciliationCandidateIds: undefined, reconciliationReviewedSeparate: undefined } }])
    if (bank.buildingId) await reconcileBuilding(bank.buildingId)
    return
  }
  const updates: { collection: 'syncedTransactions'; id: string; data: object }[] = [{ collection: 'syncedTransactions', id: bankId, data: { status: 'confirmed', assignmentStatus: 'needsReview', originatedInApp: undefined, reconciliationCandidateIds: undefined, settlementEntityId: undefined, reconciliationReviewedSeparate: true } }]
  if (linkedPaymentId && rows.some((row) => row.id === linkedPaymentId && row.mergedBankTxnId === bankId)) {
    const linkedPayment = rows.find((row) => row.id === linkedPaymentId)!
    updates.push({ collection: 'syncedTransactions', id: linkedPaymentId, data: { mergedBankTxnId: undefined, ...(linkedPayment.status === 'provisional' ? { status: 'failed' } : {}) } })
  }
  await writeDomainBatch([], updates)
  if (bank?.buildingId) await reconcileBuilding(bank.buildingId)
}
export async function resolveAmbiguousFinanceDuplicate(bankId: string, paymentId: string): Promise<void> {
  const rows = await getFinanceTransactions()
  const bank = rows.find((row) => row.id === bankId)
  const payment = rows.find((row) => row.id === paymentId)
  if (!bank || !payment || !bank.reconciliationCandidateIds?.includes(paymentId)) throw new Error('The selected payment is not a valid reconciliation candidate.')
  if (!matchesPaymentPair(bank, payment)) throw new Error('The selected payment no longer matches this imported transaction.')
  if (payment.status !== 'provisional' && payment.status !== 'confirmed') throw new Error('The selected payment is no longer eligible for reconciliation.')
  const isConfirmedDuplicate = payment.status === 'confirmed'
  await writeDomainBatch([], [
    { collection: 'syncedTransactions', id: paymentId, data: { mergedBankTxnId: bankId } },
    { collection: 'syncedTransactions', id: bankId, data: {
      status: isConfirmedDuplicate ? 'duplicate' : 'confirmed', assignmentStatus: 'assigned',
      workerId: payment.workerId, buildingId: payment.buildingId, moldId: payment.moldId,
      materialDescription: payment.materialDescription, otherExpenseType: payment.otherExpenseType,
      settlementEntityId: payment.settlementEntityId, payeeVpa: payment.payeeVpa, payeeName: payment.payeeName,
      originatedInApp: paymentId, reconciliationCandidateIds: undefined, reconciliationReviewedSeparate: undefined,
    } },
  ])
  if (bank.buildingId) await reconcileBuilding(bank.buildingId)
}
function matchesPaymentPair(bank: SyncedTransaction, payment: SyncedTransaction): boolean {
  return bank.source === 'financeImport' && bank.direction === 'debit' &&
    (payment.source === 'manualOnline' || payment.source === 'upiInApp') && payment.settlementMode === 'online' &&
    (payment.status === 'provisional' || payment.status === 'confirmed') && !payment.mergedBankTxnId &&
    bank.amount === payment.amount && bank.date === payment.date && bank.subCategory === payment.subCategory &&
    !!bank.settlementEntityId && bank.settlementEntityId === payment.settlementEntityId
}
export async function setFinanceImportTag(tag:string):Promise<void>{await updateSettings({financeImportTag:tag.trim()||'construction'})}
export async function getFinanceImportTag():Promise<string>{return (await currentSettings()).financeImportTag?.trim()||'construction'}
export async function assignTransaction(id:string,patch:Partial<SyncedTransaction>):Promise<void>{
  const existing=await read<SyncedTransaction>('syncedTransactions',id)
  await update('syncedTransactions',id,{...patch,assignmentStatus:'assigned'})
  const buildingIds=new Set([existing?.buildingId,patch.buildingId].filter((value):value is string=>!!value))
  if(existing?.subCategory==='OwnerReceipt'||patch.subCategory==='OwnerReceipt')for(const buildingId of buildingIds)await reconcileBuilding(buildingId)
}
export async function autoAssignFinanceTransactions(rows:{id:string;patch:Partial<SyncedTransaction>}[]):Promise<number>{
  const existingRows=await getFinanceTransactions()
  const existingById=new Map(existingRows.map((row)=>[row.id,row]))
  const buildingIds=new Set<string>()
  for(let offset=0;offset<rows.length;offset+=400){
    const chunk=rows.slice(offset,offset+400)
    await writeDomainBatch([],chunk.map(row=>({collection:'syncedTransactions' as const,id:row.id,data:{...row.patch,assignmentStatus:'assigned'}})))
    for(const row of chunk){
      const existing=existingById.get(row.id)
      if(existing?.subCategory==='OwnerReceipt'||row.patch.subCategory==='OwnerReceipt'){
        const buildingId=row.patch.buildingId??existing?.buildingId
        if(buildingId)buildingIds.add(buildingId)
      }
    }
  }
  for(const buildingId of buildingIds)await reconcileBuilding(buildingId)
  return rows.length
}
export async function unassignTransaction(id:string):Promise<void>{const txn=await read<SyncedTransaction>('syncedTransactions',id);await update('syncedTransactions',id,{assignmentStatus:'unassigned',buildingId:null,moldId:null,workerId:null,materialDescription:null,otherExpenseType:null});if(txn?.buildingId)await reconcileBuilding(txn.buildingId)}
export async function updateSettings(patch:Partial<Settings>):Promise<void>{const current=await currentSettings();await saveSettings({...current,...patch,updatedAt:Date.now()})}

export async function getFinanceTransactions():Promise<SyncedTransaction[]>{return listDomain<SyncedTransaction>('syncedTransactions')}
export { listDeletedFinanceTransactionIds as getDeletedFinanceTransactionIds }
export async function getFinanceReconciliationData() {
  const [transactions, buildings, owners, workers, aliases] = await Promise.all([
    withSyncStage('reconciliation.read-transactions', () => listDomain<SyncedTransaction>('syncedTransactions')),
    withSyncStage('reconciliation.read-buildings', () => listDomain<Building>('buildings')),
    withSyncStage('reconciliation.read-owners', () => listDomain<Owner>('owners')),
    withSyncStage('reconciliation.read-workers', () => listDomain<Worker>('workers')),
    withSyncStage('reconciliation.read-aliases', () => listDomain<TransactionAlias>('transactionAliases')),
  ])
  return { transactions, buildings, owners, workers, aliases }
}
export async function getAssignedFinancePage(pageSize:number,cursor?:DocumentSnapshot){return listDomainPage<SyncedTransaction>('syncedTransactions',[where('assignmentStatus','==','assigned')],pageSize,'date',cursor,'createdAt')}
export async function upsertFinanceTransactions(rows: SyncedTransaction[], retiredFingerprintIds: string[] = [], mergedPaymentIds: string[] = []): Promise<void> {
  const existingRows = await getFinanceTransactions()
  const existingIds = new Set(existingRows.map((row) => row.id))
  const creates = rows.filter((row) => !existingIds.has(row.id)).map((row) => ({ collection: 'syncedTransactions' as const, id: row.id, data: row }))
  const updates = rows.filter((row) => existingIds.has(row.id)).map((row) => ({ collection: 'syncedTransactions' as const, id: row.id, data: row }))
  const paymentUpdates = mergedPaymentIds.filter((id) => existingIds.has(id)).map((id) => ({ collection: 'syncedTransactions' as const, id, data: { mergedBankTxnId: rows.find((row) => row.originatedInApp === id)?.id } }))
  const allUpdates = [...updates, ...paymentUpdates]
  const deletes = retiredFingerprintIds.filter((id) => existingIds.has(id)).map((id) => ({ collection: 'syncedTransactions' as const, id }))
  for (let offset = 0; offset < creates.length; offset += 400) await writeDomainBatch(creates.slice(offset, offset + 400))
  for (let offset = 0; offset < allUpdates.length; offset += 400) await writeDomainBatch([], allUpdates.slice(offset, offset + 400))
  for (let offset = 0; offset < deletes.length; offset += 400) await writeDomainBatch([], [], deletes.slice(offset, offset + 400))
  const changedIds = new Set([...rows.map((row) => row.id), ...retiredFingerprintIds])
  const buildingIds = new Set([
    ...existingRows.filter((row) => changedIds.has(row.id) && row.subCategory === 'OwnerReceipt' && row.assignmentStatus === 'assigned').map((row) => row.buildingId),
    ...rows.filter((row) => row.subCategory === 'OwnerReceipt' && row.assignmentStatus === 'assigned').map((row) => row.buildingId),
  ].filter((id): id is string => !!id))
  for (const buildingId of buildingIds) await reconcileBuilding(buildingId)
}
