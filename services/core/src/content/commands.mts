// Original content/commands.rs; host routing supplies the same store and manager owners.
import type {AppStore} from '../storage/index.mts';
import type {PageCacheClearReport} from '../docling/page-cache.mts';
import {ContentCommandError,ContentError} from './error.mts';
import {ContentGcManager} from './gc-manager.mts';
import {runGc,runScan,withContentConnection} from './gc.mts';
import type {ContentGcRunReport} from './model.mts';
import {storageReport} from './references.mts';

const U64_MAX=(1n<<64n)-1n;
const saturatingAdd=(left:bigint,right:bigint)=>left+right>U64_MAX?U64_MAX:left+right;

export interface DoclingPageCacheCleaner{clearPageCache():Promise<PageCacheClearReport>}

export async function getContentStorageReport(store:AppStore,manager:ContentGcManager){try{let space:readonly[bigint,bigint];try{space=await store.contentDiskSpace();}catch(cause){throw new ContentError('Storage',cause);}return await withContentConnection(store,connection=>storageReport(connection,manager,...space));}catch(cause){throw ContentCommandError.from(cause instanceof ContentError?cause:new ContentError('Cancelled'));}}
export function getContentGcStatus(manager:ContentGcManager){return manager.status();}
export function cancelContentGc(manager:ContentGcManager){return manager.cancel();}
async function managed<T>(manager:ContentGcManager,work:(manager:ContentGcManager)=>Promise<T>){const owned=manager.clone();try{owned.begin();}catch(cause){throw ContentCommandError.from(cause as ContentError);}try{try{return await work(owned.clone());}catch(cause){throw ContentCommandError.from(cause instanceof ContentError?cause:new ContentError('Cancelled'));}}finally{owned.finish();}}
export function scanContentStorage(store:AppStore,manager:ContentGcManager){return managed(manager,owned=>runScan(store.clone(),owned));}
export function startContentGc(store:AppStore,manager:ContentGcManager,includeGracePeriod:boolean,doclingCache?:DoclingPageCacheCleaner|null):Promise<ContentGcRunReport>{
  return managed(manager,async owned=>{
    const report=await runGc(store.clone(),owned,includeGracePeriod);
    if(!doclingCache)return report;
    try{
      owned.checkCancelled();
      const cleared=await doclingCache.clearPageCache();
      return {
        ...report,
        deletedObjectCount:saturatingAdd(report.deletedObjectCount,cleared.deletedFileCount),
        deletedBytes:saturatingAdd(report.deletedBytes,cleared.deletedBytes),
        cleanupWarnings:[...report.cleanupWarnings,...cleared.warnings],
      };
    }catch(cause){
      if(cause instanceof ContentError&&cause.kind==='Cancelled')throw cause;
      return {...report,cleanupWarnings:[...report.cleanupWarnings,'docling_page_cache_cleanup_failed']};
    }
  });
}
