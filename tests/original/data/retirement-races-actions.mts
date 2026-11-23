/** Original thread closures and scalar-function setup, separate from the pending
 * physical shared-owner worker host. The Core operations are real calls here. */
import type{Database}from'../../../services/core/src/data-interface/database.mts';
import type{JournalCommand}from'../../../services/core/src/data-interface/journal.mts';
import type{CancelPreviewIntent}from'../../../services/core/src/data-interface/sql-immediate/preview-cancel.mts';
import type{WriteOptions}from'../../../packages/data-runtime/src/contracts.mts';
import type{OriginalResult}from'./retirement-races-types.mts';
export interface Sender<Value>{send(value:Value):void}
/** Rust Result is observed as a value by mpsc, not as an unhandled JS rejection. */
async function result<Value>(operation:()=>Promise<Value>):Promise<OriginalResult<Value>>{try{return{ok:true,value:await operation()};}catch(error){return{ok:false,error};}}
export function startDirect(writer:Database,command:JournalCommand,options:WriteOptions){return result(()=>writer.write(command,options));}
export function cancelDirect(writer:Database,intent:CancelPreviewIntent){return result(()=>writer.cancelQueuePreview(intent));}
export async function cancelReporting(writer:Database,intent:CancelPreviewIntent,entered:Sender<void>,completed:Sender<OriginalResult<Awaited<ReturnType<Database['cancelQueuePreview']>>>>):Promise<void>{
 entered.send();completed.send(await result(()=>writer.cancelQueuePreview(intent)));
}
export async function startReporting(writer:Database,command:JournalCommand,options:WriteOptions,entered:Sender<void>,completed:Sender<OriginalResult<Awaited<ReturnType<Database['write']>>>>):Promise<void>{
 entered.send();completed.send(await result(()=>writer.write(command,options)));
}
/** Executed on the same physical SQL owner that later executes the TEMP trigger.
 * Native createScalarFunction API binding remains an ordinary compile/adapter gate. */
export async function installScalarFunction(writer:Database,name:string,arity:number,flags:'SQLITE_UTF8',callback:()=>number|Promise<number>):Promise<void>{
 const db=await writer.lock();try{
  const physical=db.raw as unknown as {asyncFunction?: (name:string,options:Record<string, boolean>,arity:number,callback:()=>number|Promise<number>,timeoutMs?:number)=>unknown; function:(name:string,options:Record<string, boolean>,callback:()=>number|Promise<number>)=>unknown};
  if(typeof physical.asyncFunction==='function') physical.asyncFunction(name,{deterministic:false,innocuous:false,directOnly:false},arity,callback,30_000);
  else physical.function(name,{deterministic:false,innocuous:false,directOnly:false},callback);
 }finally{await db.close();}
}
