import {StaticPaperContextReader} from '../../../../src/agent/reading-context.mts';
/** Original materialize.rs cfg(test) materialize_in, plus prepare_with_epoch's original cfg unmanaged branch. */
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import {isNilUuid} from '@research-assistant/agent-core/primitives';
import {Error as PaperError,StorageFailure,storageError,checkBinding,type PrepareRequest} from '../../../../src/agent/reading-submission.mts';
import {materializeAfterBinding,type Model} from '../../../../src/agent/reading-submission/materialize.mts';
import {Flow} from '../../../../src/ai/structured-resource-validation/flow.mts';
import {AgentHost,toAgentModelSelection,type AgentModelResolver} from '../../../../src/agent/model.mts';
import type {AppStore} from '../../../../src/storage/app-store.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import {PaperPrepareIntent} from '../../../../src/data-interface/sql-immediate/paper-prepare.mts';
import {WorkerRetention} from '../../../../src/agent/repository/catalog/worker-retention.mts';
import {prepare as prepareTransaction} from './reading-transaction.mts';
export async function materializeIn(tx:Connection,store:AppStore,request:PrepareRequest,model:Model):Promise<SubmissionRecord>{await checkBinding(tx,request.conversationId,request.paperId);let source;try{source=store.requirePaperReadingSource();}catch{throw new PaperError('Unavailable');}try{return await materializeAfterBinding(tx,store,request,model,new StaticPaperContextReader(source));}catch(flow){if(!(flow instanceof Flow))throw flow;if(flow.kind==='fail')throw flow.failure.error;throw new globalThis.Error('static paper materialization cannot pause');}}
async function blocking<T>(body:()=>Promise<T>):Promise<T>{const owner=new WorkerRetention();let result:{ok:true;value:T}|{ok:false;error:unknown};try{result=await owner.spawn(async()=>{try{return{ok:true as const,value:await body()};}catch(error){return{ok:false as const,error};}});}catch{throw new PaperError('Unavailable');}finally{await owner[Symbol.asyncDispose]();}if(!result.ok)throw result.error;return result.value;}
/** Complete original prepare_with_epoch including its cfg(test) managed choice and unmanaged materialization. */
export async function prepareWithEpochForTest(store:AppStore,models:AgentModelResolver,request:PrepareRequest,expectedEpoch:string|null){
 if(isNilUuid(request.conversationId)||isNilUuid(request.requestId)||Buffer.byteLength(request.text)>1_048_576)throw new PaperError('InvalidInput');try{request.retrieval?.validate();}catch{throw new PaperError('InvalidInput');}
 await blocking(async()=>{let guard;try{guard=await store.connection();}catch{throw new PaperError('Unavailable');}try{await checkBinding(guard.raw,request.conversationId,request.paperId);}finally{await guard.close();}});
 const intent=new PaperPrepareIntent(request,expectedEpoch),database=store.sharedAgentConnection(),managed=database.logged();if(expectedEpoch!==null&&!managed)throw new PaperError('Unavailable');
 if(managed){const binding=store.nativeNoteTrace();let replayed;if(binding!==null)replayed=await binding.service.replayPaperSubmission(store,binding.packageKey,intent);else{let source;try{source=store.requirePaperReadingSource();}catch{throw new PaperError('Unavailable');}replayed=await blocking(async()=>{try{return await database.replayPaperPrepareWithReceipt(intent,source);}catch(error){throw storageError(error);}});}if(replayed!==null)return replayed;}
 let model;try{model=await models.prepare(AgentHost.Reading,request.model===null?null:toAgentModelSelection(request.model));}catch{throw new PaperError('ModelUnavailable');}const identity=model.identity(),reasoning=model.reasoningEffort(),tier=model.serviceTier();
 if(!managed)return blocking(async()=>{let guard;try{guard=await store.connection();}catch{throw new PaperError('Unavailable');}try{return[await prepareTransaction(guard,request.conversationId,request.requestId,tx=>materializeIn(tx,store,request,[identity,reasoning,tier])),null] as const;}finally{await guard.close();}});
 const selected=store.nativeNoteTrace();if(selected!==null)return selected.service.preparePaperSubmission(store,selected.packageKey,intent,[identity,reasoning,tier]);
 const owner=new WorkerRetention();let result:{ok:true;value:Awaited<ReturnType<typeof database.preparePaperWithReceipt>>}|{ok:false;error:unknown};try{result=await owner.spawn(async()=>{try{return{ok:true as const,value:await database.preparePaperWithReceipt(intent,{store,model:[identity,reasoning,tier]})};}catch(error){return{ok:false as const,error:storageError(error)};}});}catch{throw new PaperError('Storage',new StorageFailure('DATA_SQL_COMMIT_UNKNOWN',request.requestId,null,null,'paper-prepare-worker','worker_join_failed',null,null));}finally{await owner[Symbol.asyncDispose]();}if(!result.ok)throw result.error;return result.value;
}
