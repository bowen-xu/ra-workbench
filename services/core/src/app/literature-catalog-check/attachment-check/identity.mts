/** Original attachment_check/identity.rs: accepted SQL read owns lifetime through retirement. */
import {observeSql} from '../../../storage/sql-authorizer.mts';
import type{JsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';import{rustEqual}from'@research-assistant/workbench-backend-sdk/rust-values';
import type{AppStore}from'../../../storage/index.mts';import type{LiteratureTraceService}from'../../../runtime-plugins/literature-trace/service.mts';import{NativeHostError}from'../../../runtime-plugins/native/diagnostics.mts';import{OwnedTask,deadline,waitOwned,NativeWaitTimeout}from'../../../runtime-plugins/native/owned-task.mts';
import{diagnostic,require}from'./scenarios.mts';import*as fixture from'./fixture.mts';import*as readback from'./readback.mts';
/** Shared atomic words correspond to the original Mutex<bool>/Condvar and AtomicBool. */
class Release{
 readonly words=new Int32Array(new SharedArrayBuffer(3*4));
 close():void{Atomics.store(this.words,0,1);Atomics.notify(this.words,0);}
 async entered(signal:AbortSignal):Promise<void>{if(Atomics.load(this.words,2)!==0)return;const result=await waitOwned(Promise.resolve(Atomics.waitAsync(this.words,2,0,10_000).value),signal);if(result==='timed-out')throw new Error('no-RPC read did not reach actual SQL gate');}
 timedOut():boolean{return Atomics.load(this.words,1)!==0;}
}
export async function run(store:AppStore,service:LiteratureTraceService,key:string,attachment:string):Promise<JsonValue>{
 const before=await readback.snapshot(store);{const db=await store.connection();try{await db.raw.run("update reading_states set zoom='private synthetic attachment invalid zoom' where attachment_id=?1",attachment);}finally{await db.close();}}
 const release=new Release();
 {const db=await store.connection();try{await observeSql(db.raw,[{action:20,argument1:'reading_states',gate:{buffer:release.words.buffer,entered:2,released:0,timedOut:1,timeoutMs:20_000}}]);}finally{await db.close();}}
 const worker=new OwnedTask(()=>service.attachments(store,key,{kind:'getState',itemId:fixture.PAPER,attachmentId:attachment}));
 try{
  try{await deadline(10_000,signal=>release.entered(signal));}catch(cause){if(cause instanceof NativeWaitTimeout)throw new Error('no-RPC read did not reach actual SQL gate');throw cause;}
  let shutdownSettled=false;const shutdown=service.shutdown().finally(()=>{shutdownSettled=true;});shutdown.catch(()=>undefined);await Promise.resolve();require(!shutdownSettled,'shutdown did not wait for accepted read owner');release.close();
  let error:NativeHostError|null=null;try{await deadline(20_000,signal=>worker.take(signal));}catch(cause){if(cause instanceof NativeWaitTimeout)throw new Error('accepted read/retirement did not settle');if(!(cause instanceof NativeHostError))throw cause;error=cause;}if(error===null)throw new Error('invalid real reading-state codec unexpectedly succeeded');
  try{await deadline(20_000,signal=>waitOwned(shutdown,signal));}catch(cause){if(cause instanceof NativeWaitTimeout)throw new Error('actual owner shutdown did not settle');throw cause;}
  {const db=await store.connection();try{await observeSql(db.raw,null);}finally{await db.close();}}
  {const db=await store.connection();try{await db.raw.run('update reading_states set zoom=3.0 where attachment_id=?1',attachment);}finally{await db.close();}}
  const value=diagnostic(error,key,'storage_error',false);require(error.requestId===null&&error.dataError!==null&&error.dataError.resourceId==='literature.attachments.reading-state-get'&&error.dataError.safeCause==='invalid_column_type'&&!release.timedOut()&&rustEqual(await readback.snapshot(store),before),'no-RPC retirement inherited old request or changed fixed SQL prefix');
  return{failure:value,noNewCatalogRequest:true,shutdownWaitedForActualSqlAndRetirement:true,observerOnlyAllowedSql:true,noArbitrarySleepOrSyntheticCleanup:true};
 }finally{release.close();}
}
