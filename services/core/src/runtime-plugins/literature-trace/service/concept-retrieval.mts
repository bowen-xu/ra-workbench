import {StorageError} from '../../../storage/error.mts';
import {traceRuntimeError} from '../service-error.mts';
// Finite retrieval calls reuse the actual host, cancellation signal and operation lifetime.
import type {ConceptRetrievalDecisionV1,ConceptRetrievalInputV1,ConceptRetrievalPreview,ConceptRetrievalPreviewDraft} from '@research-assistant/workbench-backend-sdk/concept-retrieval';
import {ConceptRetrievalDecisionV1Serde,ConceptRetrievalInputV1Serde} from '@research-assistant/workbench-backend-sdk/concept-retrieval';
import {encodePayload,decodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../../../storage/index.mts';
import type {EmbeddingAccess} from '../../../ai/embedding.mts';
import type {CancellationSignal} from '../../../ai/provider/cancellation.mts';
import {ConceptRetrievalError} from '../../../ai/knowledge-contracts.mts';
import type {DecisionOrigin} from '../../../ai/structured-resource-validation/flow.mts';
import {RetrievalResources} from '../../literature-retrieval/resources.mts';
import {Error as RetrievalFailure} from '../../literature-retrieval/failure.mts';
import * as retrievalExecute from '../../literature-retrieval/execute.mts';
import * as traceRead from '../../literature-retrieval/trace-read.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import * as package_ from '../../native/package.mts';
import {LiteratureTraceService} from '../service.mts';
async function nativeWorker<T>(run:()=>Promise<T>,join:()=>NativeHostError):Promise<T>{const task=new OwnedTask(async()=>{try{return{Ok:await run()} as const;}catch(cause){if(cause instanceof NativeHostError)return{Err:cause} as const;throw cause;}});let result;try{result=await task.take();}catch{throw join();}if('Err'in result)throw result.Err;return result.Ok;}
export async function previewConceptRetrieval(self:LiteratureTraceService,store:AppStore,key:string,embedding:EmbeddingAccess,draft:ConceptRetrievalPreviewDraft,signal:CancellationSignal):Promise<ConceptRetrievalPreview>{
  const lifetime=await self.doiOperations.read();
  // Stopping cancels the actual owned operation and awaits its settlement, preserving the original work-first lifetime.
  const stop=()=>signal.cancel();self.stopped.signal.addEventListener('abort',stop,{once:true});
  try{const work=retrievalExecute.preview(self,store,key,embedding,draft,signal);if(self.stopped.signal.aborted)stop();return await work;}finally{self.stopped.signal.removeEventListener('abort',stop);lifetime.release();}
}
export async function readConceptRetrievalTrace(self:LiteratureTraceService,store:AppStore,key:string,trace:string):Promise<ConceptRetrievalPreview>{const lifetime=await self.doiOperations.read();try{
  try{const resources=await conceptRetrievalResources(self,key);const task=new OwnedTask(async()=>{try{let guard;try{guard=await store.connection();}catch(cause){if(!(cause instanceof StorageError))throw cause;throw new RetrievalFailure('Original',new ConceptRetrievalError('Storage',cause));}try{return{Ok:await traceRead.read(guard.raw,resources,trace)} as const;}finally{await guard.close();}}catch(cause){if(cause instanceof RetrievalFailure)return{Err:cause} as const;throw cause;}});let result;try{result=await task.take();}catch{throw new RetrievalFailure('Unsettled');}if('Err'in result)throw result.Err;return result.Ok;
  }catch(cause){if(!(cause instanceof RetrievalFailure)&&!(cause instanceof NativeHostError))throw cause;const failure=cause instanceof RetrievalFailure?cause:cause instanceof NativeHostError?new RetrievalFailure('Native',cause):cause;const value=failure.intoWire(null,trace,'source-read','notStarted');value.retrievalOperation='trace-read';throw value;}
}finally{lifetime.release();}}
export async function conceptRetrievalResources(self:LiteratureTraceService,key:string):Promise<RetrievalResources>{self.available();return nativeWorker(async()=>{const accepted=await package_.acceptConceptRetrieval(self.catalog,key);try{return await RetrievalResources.load(self.catalog,accepted);}catch(cause){throw traceRuntimeError(cause).package(key);}},()=>LiteratureTraceService.error('plugin_host_resource_worker_unsettled','检索资源检查未确认完成。'));}
export async function conceptRetrievalRule(self:LiteratureTraceService,key:string,input:ConceptRetrievalInputV1):Promise<readonly[ConceptRetrievalDecisionV1,DecisionOrigin]>{
  self.available();const encoded=await nativeWorker(async()=>{await package_.acceptConceptRetrieval(self.catalog,key);try{return encodePayload(input,ConceptRetrievalInputV1Serde);}catch{throw LiteratureTraceService.error('plugin_host_source_input_invalid','检索规则输入无法编码。');}},()=>LiteratureTraceService.error('plugin_host_source_worker_unsettled','检索输入准备未确认完成。'));
  if(process.platform==='win32')throw LiteratureTraceService.error('plugin_host_platform_unsupported','此平台尚未提供文献宿主。');
  const slot=await self.hostMutex.acquire();try{
    self.available();let result;
    try{
      const host=await self.ensureHost(key);self.available();const before=host.requestIdentity();let output;
      try{output=await host.catalogCall({kind:'prepareConceptRetrieval',input:{cborBase64:encoded}},60000,self.stopped.signal);}catch(cause){if(!(cause instanceof NativeHostError))throw cause;let failure=cause;if(self.stopped.signal.aborted)failure=LiteratureTraceService.error('plugin_host_stopping','应用正在关闭概念检索规则准备。');const current=host.requestIdentity();if(current!==null&&(before===null||current[0]!==before[0]||current[1]!==before[1])){failure.instanceId=current[0];failure.requestId=current[1];}else failure.requestId=null;throw failure;}
      if(output.kind!=='conceptRetrieval')throw host.error('plugin_host_response_mismatch','检索规则结果种类不匹配。');
      const decision=await nativeWorker(async()=>{if(output.outcome.input.cborBase64!==encoded)return null;try{return decodePayload(output.outcome.decisionCborBase64,ConceptRetrievalDecisionV1Serde);}catch{return null;}},()=>host.error('plugin_host_source_worker_unsettled','检索规则结果检查未确认完成。'));
      if(decision===null)throw host.error('plugin_host_response_mismatch','检索规则结果与原输入不匹配。');
      const identity=host.requestIdentity();if(identity===null)throw host.error('plugin_host_response_mismatch','检索规则结果缺少本次身份。');
      result={Ok:[decision,{packageKey:key,instanceId:identity[0],nativeRequestId:identity[1]}] as const};
    }catch(cause){if(!(cause instanceof NativeHostError))throw cause;result={Err:cause};}
    return await self.finishDomain(result);
  }finally{slot.release();}
}
