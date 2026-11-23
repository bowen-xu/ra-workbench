/** Original two real shared-owner thread/UDF tests require this concrete Node
 * worker adapter; no Promise-only substitute or fake successful worker exists. */
import type{Database}from'../../../services/core/src/data-interface/database.mts';
import type{JournalCommand}from'../../../services/core/src/data-interface/journal.mts';
import type{WriteOptions,WriteReceipt}from'../../../packages/data-runtime/src/contracts.mts';
import type{CancelPreviewIntent}from'../../../services/core/src/data-interface/sql-immediate/preview-cancel.mts';
export type OriginalResult<T>={ok:true;value:T}|{ok:false;error:unknown};
export type Received<T>={kind:'received';value:OriginalResult<T>}|{kind:'timeout'};
export interface OwnedThreadCall<T>{entered(timeoutMs:number):Promise<void>;receive(timeoutMs:number):Promise<Received<T>>;join():Promise<OriginalResult<T>>}
export interface RetirementRaceBindings{
 installScalarFunction(db:Database,name:string,arity:number,flags:'SQLITE_UTF8',callback:()=>number|Promise<number>):Promise<void>;
 spawnWrite(db:Database,command:JournalCommand,options:WriteOptions):Promise<OwnedThreadCall<Awaited<ReturnType<Database['write']>>>>;
 spawnCancel(db:Database,intent:CancelPreviewIntent):Promise<OwnedThreadCall<Awaited<ReturnType<Database['cancelQueuePreview']>>>>;
}
