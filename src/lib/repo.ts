import { where } from 'firebase/firestore'
import { uuid } from './ids'
import { todayISO } from './dates'
import { withWage } from './compute/wage'
import { billTotals } from './compute/bill'
import type { Attendance, Building, CategoryMap, Mold, OtherExpenseType, Owner, Settings, SubCategory, SyncedTransaction, Worker, FoodEntry as FoodHistEntry } from './types'
import { DEFAULTS, DEFAULT_SHIFT_BLOCKS, normalizeCategoryName } from './constants'
import { listDomain, saveSettings, softDeleteDomain, softDeleteAttendanceWithBlocks, writeAttendanceWithBlocks, writeDomain, writeDomainBatch, getDomain, getAccountSettings } from './firestoreData'
import type { DomainCollection } from './firestoreTypes'

const currentSettings = async (): Promise<Settings> => (await getAccountSettings<Settings>()) ?? {
  id: 'app', shiftBlocks: DEFAULT_SHIFT_BLOCKS, defaultFoodBreakfast: DEFAULTS.foodBreakfast, defaultFoodLunch: DEFAULTS.foodLunch,
  defaultFoodPerDay: DEFAULTS.foodPerDay, defaultFoodPerWeek: DEFAULTS.foodPerWeek,
  defaultMaxDaysPerWeek: DEFAULTS.maxDaysPerWeek, collectAlertDays: DEFAULTS.collectAlertDays,
  weekStartsOn: DEFAULTS.weekStartsOn, appLock: { enabled: false }, updatedAt: Date.now(),
}
const create = (name: DomainCollection, id: string, value: object) => writeDomain(name, id, value, { create: true })
const update = (name: DomainCollection, id: string, value: object) => writeDomain(name, id, value)
const activeRows = <T>(name: DomainCollection) => listDomain<T>(name)
const read = <T>(name: DomainCollection, id: string) => getDomain<T>(name, id)

export async function createBuilding(data: Partial<Building> = {}): Promise<string> {
  const id = data.id ?? uuid(); await create('buildings', id, { status: 'Yet to Start', ...data, id }); return id
}
export async function updateBuilding(id: string, patch: Partial<Building>): Promise<void> { await update('buildings', id, patch) }
export async function deleteBuilding(id: string): Promise<void> {
  const [molds, attendance] = await Promise.all([listDomain<Mold>('molds', [where('buildingId', '==', id)]), listDomain<Attendance>('attendance', [where('buildingId', '==', id)])])
  await writeDomainBatch([], [], [...molds.map(x => ({ collection: 'molds' as const, id: x.id })), ...attendance.map(x => ({ collection: 'attendance' as const, id: x.id, attendance: { workerId: x.workerId, date: x.date, blocks: x.blocks } })), { collection: 'buildings', id }])
}
export async function nextMoldOrder(buildingId: string): Promise<number> { return (await listDomain<Mold>('molds', [where('buildingId', '==', buildingId)])).reduce((m,x)=>Math.max(m,x.order),0)+1 }
export async function createMold(data: Partial<Mold> & { buildingId: string; floorName: string }): Promise<string> {
  const id=data.id??uuid(), order=data.order??await nextMoldOrder(data.buildingId); await create('molds',id,{workStatus:'Not Started',paymentStatus:'Not Billed',...data,id,order,floorName:data.floorName.trim()}); return id
}
export async function updateMold(id: string, patch: Partial<Mold>): Promise<void> { await update('molds',id,patch) }
export async function saveMoldBill(id: string, bill: NonNullable<Mold['bill']>): Promise<void> {
  const t=billTotals(bill); await update('molds',id,{bill:{...bill,updatedAt:Date.now()},billAmount:t.total>0?Math.round(t.total):undefined,sqft:t.sqft>0?t.sqft:undefined})
}
export async function deleteMold(id: string): Promise<void> {
  const attendance=await listDomain<Attendance>('attendance',[where('moldId','==',id)])
  // Intentionally keep attendance records and only clear mold linkage so markers remain visible.
  await writeDomainBatch([],attendance.map(a=>({collection:'attendance' as const,id:a.id,data:{moldId:null}})),[{collection:'molds',id}])
}
export async function createWorker(data: Partial<Worker> & {name:string;dailyWage?:number;effectiveFrom?:string}):Promise<string>{
  const id=data.id??uuid(),s=await currentSettings(),{dailyWage,effectiveFrom,wageHistory,...rest}=data
  const history=wageHistory?.length?[...wageHistory].sort((a,b)=>a.effectiveFrom.localeCompare(b.effectiveFrom)):[{effectiveFrom:effectiveFrom||todayISO(),dailyWage:dailyWage??0}]
  await create('workers',id,{type:'Helper',active:true,foodMode:'meal',foodBreakfast:s.defaultFoodBreakfast,foodLunch:s.defaultFoodLunch,foodPerDay:s.defaultFoodPerDay,foodPerWeek:s.defaultFoodPerWeek,maxDaysPerWeek:s.defaultMaxDaysPerWeek,...rest,wageHistory,id,name:data.name.trim()});return id
}
export async function updateWorker(id:string,patch:Partial<Worker>):Promise<void>{await update('workers',id,patch)}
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
export async function createAttendance(data:Partial<Attendance>&{workerId:string;buildingId:string;date:string}):Promise<string>{const id=data.id??uuid(),blocks=data.blocks??[];await assertNoBlockClash(data.workerId,data.date,blocks);await writeAttendanceWithBlocks(id,{blocks:[],dayFraction:0,...data,id},blocks);return id}
export async function updateAttendance(id:string,patch:Partial<Attendance>):Promise<void>{const old=await read<Attendance>('attendance',id);if(!old)return;const workerId=patch.workerId??old.workerId,date=patch.date??old.date,blocks=patch.blocks??old.blocks;await assertNoBlockClash(workerId,date,blocks,id);await writeAttendanceWithBlocks(id,{...old,...patch,workerId,date,id},blocks,old)}
export async function deleteAttendance(id:string):Promise<void>{const a=await read<Attendance>('attendance',id);if(a)await softDeleteAttendanceWithBlocks(id,a.workerId,a.date,a.blocks)}
export async function createOtherExpenseType(name:string):Promise<string>{const normalized=name.trim().toLowerCase(),existing=(await activeRows<OtherExpenseType>('otherExpenseTypes')).find(t=>t.name.toLowerCase()===normalized);if(existing)return existing.id;const id=uuid();await create('otherExpenseTypes',id,{id,name:name.trim()});return id}
export async function removeOtherExpenseType(id:string):Promise<void>{await softDeleteDomain('otherExpenseTypes',id)}
export async function setCategoryMap(sourceName:string,type:SubCategory):Promise<void>{const norm=normalizeCategoryName(sourceName),items=await activeRows<CategoryMap>('categoryMap'),existing=items.find(c=>normalizeCategoryName(c.sourceName)===norm);if(existing)await update('categoryMap',existing.id,{type,sourceName});else{const id=uuid();await create('categoryMap',id,{id,sourceName,type})}}
export async function getCategoryMap(sourceName:string):Promise<SubCategory|undefined>{const norm=normalizeCategoryName(sourceName);return (await activeRows<CategoryMap>('categoryMap')).find(c=>normalizeCategoryName(c.sourceName)===norm)?.type}
export async function assignTransaction(id:string,patch:Partial<SyncedTransaction>):Promise<void>{await update('syncedTransactions',id,{...patch,assignmentStatus:'assigned'})}
export async function unassignTransaction(id:string):Promise<void>{await update('syncedTransactions',id,{assignmentStatus:'unassigned',buildingId:null,moldId:null,workerId:null,materialDescription:null,otherExpenseType:null})}
export async function updateSettings(patch:Partial<Settings>):Promise<void>{const current=await currentSettings();await saveSettings({...current,...patch,updatedAt:Date.now()})}

export async function getFinanceTransactions():Promise<SyncedTransaction[]>{return listDomain<SyncedTransaction>('syncedTransactions')}
export async function upsertFinanceTransactions(rows: SyncedTransaction[], retiredIds: string[] = []): Promise<void> {
  const existingIds = new Set((await getFinanceTransactions()).map((row) => row.id))
  const creates = rows.filter((row) => !existingIds.has(row.id)).map((row) => ({ collection: 'syncedTransactions' as const, id: row.id, data: row }))
  const updates = rows.filter((row) => existingIds.has(row.id)).map((row) => ({ collection: 'syncedTransactions' as const, id: row.id, data: row }))
  await writeDomainBatch(creates, updates, retiredIds.map((id) => ({ collection: 'syncedTransactions' as const, id })))
}
