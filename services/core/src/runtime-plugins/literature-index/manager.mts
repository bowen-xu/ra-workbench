// Original single active registration. Owned release stays with worker/reconciler completion.
import {CancellationSignal} from '../../ai/provider/cancellation.mts';
import {EmbeddingCallError,type EmbeddingAccess} from '../../ai/embedding.mts';
import {ProviderError,ProviderErrorKind} from '../../ai/provider/model.mts';
import {SemanticIndexError} from '../../ai/knowledge-contracts.mts';
import type {IndexHost} from './host.mts';
import {Error as IndexError} from './failure.mts';
import {runEmbeddingJob} from './worker.mts';
interface ActiveJob{jobId:string;cancellation:CancellationSignal}
export class IndexRegistration implements Disposable{private released=false;constructor(readonly manager:SemanticIndexManager,readonly jobId:string,private readonly cancellation:CancellationSignal){}signal(){return this.cancellation;}[Symbol.dispose](){if(!this.released){this.released=true;this.manager.release(this.jobId);}}}
export class SemanticIndexManager{
  private active:ActiveJob|null=null;private poisoned=false;
  private withActive<T>(operation:()=>T):T{if(this.poisoned)throw new SemanticIndexError('WorkerUnavailable');try{return operation();}catch(cause){if(!(cause instanceof SemanticIndexError))this.poisoned=true;throw cause;}}
  registerOwned(jobId:string){return new IndexRegistration(this,jobId,this.register(jobId));}
  register(jobId:string){return this.withActive(()=>{if(this.active!==null){if(this.active.jobId===jobId)return this.active.cancellation;throw new SemanticIndexError('InvalidInput','当前已有 semantic index job 运行');}const cancellation=new CancellationSignal();this.active={jobId,cancellation};return cancellation;});}
  async cancel(jobId:string){const signal=this.withActive(()=>this.active?.jobId===jobId?this.active.cancellation:null);if(signal===null)return false;await signal.cancel();return true;}
  private remove(jobId:string){if(this.poisoned)return;this.withActive(()=>{if(this.active?.jobId===jobId)this.active=null;});}
  release(jobId:string){this.remove(jobId);}
}
export async function executeJob(host:IndexHost,embedding:EmbeddingAccess,jobId:string,cancellation:CancellationSignal){const[job,configuration]=await host.prepareJob(embedding,jobId);if(job.providerId!==configuration.providerId()||configuration.modelId()!==job.modelId)throw IndexError.fromSemantic(new SemanticIndexError('Provider','embedding_space_mismatch'));let response;try{response=await configuration.embed([job.renderedText],job.dimension,cancellation);}catch(cause){if(!(cause instanceof EmbeddingCallError))throw cause;throw IndexError.fromSemantic(cause.kind==='Configuration'?new SemanticIndexError('Provider','configuration'):providerFailure(cause.providerError!));}const vector=response.vectors[0];if(vector===undefined)throw IndexError.fromSemantic(new SemanticIndexError('Provider','invalid_response'));await runEmbeddingJob(host,jobId,vector,cancellation);}
function providerFailure(error:ProviderError){return error.kind==='Canceled'?new SemanticIndexError('Canceled'):new SemanticIndexError('Provider',ProviderErrorKind.code(error.kind));}
export function errorCode(error:SemanticIndexError){switch(error.kind){case'Canceled':return'canceled';case'Provider':return String(error.detail);case'InvalidInput':return'invalid_input';case'EngineLoad':case'EngineAbiMismatch':case'EngineProtocol':case'EngineOperation':return'semantic_engine_failure';case'Database':case'Storage':return'storage_error';case'WorkerUnavailable':return'worker_unavailable';}}
