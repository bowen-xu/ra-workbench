// Original content/mod.rs module surface and hourly process-owned maintenance loop.
import {setTimeout as sleep} from 'node:timers/promises';
import type {AppStore} from '../storage/index.mts';
import {PHYSICAL_SQL} from '../physical-original-sql.mts';
import {PdfObjectStore} from './pdf-objects.mts';
import {ContentGcManager} from './gc-manager.mts';
import {recoverQuarantine,runGc,runScan,withContentConnection} from './gc.mts';
export {PdfImportSource,PdfObjectError,PdfObjectStore} from './pdf-objects.mts';
export {StoredObjectRead,StoredObjectReadError} from './stored-read.mts';
export {noteImageDisplayName} from './asset-name.mts';
export * from './commands.mts';
export {ContentGcManager};
/** The original AppStore inherent capability, no SQL or lock acquisition. */
export function pdfObjects(store:AppStore){return PdfObjectStore.forDirectory(store.contentDirectory());}
export function scheduleStartupMaintenance(store:AppStore,manager:ContentGcManager){void(async()=>{for(;;){try{await runScheduledMaintenancePass(store.clone(),manager.clone());}catch{/* original JoinError is ignored, hourly loop survives */}await sleep(60*60*1000);}})();}
export async function runScheduledMaintenancePass(store:AppStore,manager:ContentGcManager){try{manager.begin();try{try{manager.setPhase('recovery');}catch{}try{await recoverQuarantine(store,manager);}catch{}}finally{manager.finish();}}catch{/* another job owns the manager */}let initial=false,daily=false;try{[initial,daily]=await withContentConnection(store,async connection=>{const row=await connection.get(PHYSICAL_SQL['content/mod.rs:run_scheduled_maintenance_pass'][0]);if(!row)throw new Error('Query returned no rows');const values=Object.values(row);return values.slice(0,2).map(value=>{if(typeof value!=='number'&&typeof value!=='bigint')throw new TypeError('Invalid column type: expected INTEGER');return value!==0&&value!==0n;}) as [boolean,boolean];});}catch{}if(!initial&&!daily)return;try{manager.begin();}catch{return;}try{if(daily)await runGc(store,manager,false);else await runScan(store,manager);}catch{}finally{manager.finish();}}
