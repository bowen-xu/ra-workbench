// Original content/commands.rs; host routing supplies the same store and manager owners.
import type {AppStore} from '../storage/index.mts';
import {ContentCommandError,ContentError} from './error.mts';
import {ContentGcManager} from './gc-manager.mts';
import {runGc,runScan,withContentConnection} from './gc.mts';
import {storageReport} from './references.mts';
export async function getContentStorageReport(store:AppStore,manager:ContentGcManager){try{let space:readonly[bigint,bigint];try{space=await store.contentDiskSpace();}catch(cause){throw new ContentError('Storage',cause);}return await withContentConnection(store,connection=>storageReport(connection,manager,...space));}catch(cause){throw ContentCommandError.from(cause instanceof ContentError?cause:new ContentError('Cancelled'));}}
export function getContentGcStatus(manager:ContentGcManager){return manager.status();}
export function cancelContentGc(manager:ContentGcManager){return manager.cancel();}
async function managed<T>(manager:ContentGcManager,work:(manager:ContentGcManager)=>Promise<T>){const owned=manager.clone();try{owned.begin();}catch(cause){throw ContentCommandError.from(cause as ContentError);}try{try{return await work(owned.clone());}catch(cause){throw ContentCommandError.from(cause instanceof ContentError?cause:new ContentError('Cancelled'));}}finally{owned.finish();}}
export function scanContentStorage(store:AppStore,manager:ContentGcManager){return managed(manager,owned=>runScan(store.clone(),owned));}
export function startContentGc(store:AppStore,manager:ContentGcManager,includeGracePeriod:boolean){return managed(manager,owned=>runGc(store.clone(),owned,includeGracePeriod));}
