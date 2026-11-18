// Original bounded preview registrations. Inline cfg(test) cases remain deferred, not part of production.
import {rustTrim} from '@research-assistant/workbench-backend-sdk/rust-values';
import {CancellationSignal} from '../../ai/provider/cancellation.mts';
import {ConceptRetrievalError} from '../../ai/knowledge-contracts.mts';
const MAX_ACTIVE_PREVIEWS=8;
export class ConceptRetrievalManager{
  private readonly active=new Map<string,CancellationSignal>();private poisoned=false;
  private withActive<T>(operation:()=>T):T{if(this.poisoned)throw new ConceptRetrievalError('WorkerUnavailable');try{return operation();}catch(cause){if(!(cause instanceof ConceptRetrievalError))this.poisoned=true;throw cause;}}
  private register(requestId:string){if(rustTrim(requestId)===''||Buffer.byteLength(requestId)>160)throw new ConceptRetrievalError('InvalidInput','概念网络检索请求 ID 无效');return this.withActive(()=>{if(this.active.has(requestId)||this.active.size>=MAX_ACTIVE_PREVIEWS)throw new ConceptRetrievalError('InvalidInput','概念网络检索请求已在运行或并发数量已满');const signal=new CancellationSignal();this.active.set(requestId,signal);return signal;});}
  async cancel(requestId:string){const signal=this.withActive(()=>this.active.get(requestId));if(signal===undefined)return false;await signal.cancel();return true;}
  release(requestId:string){if(this.poisoned)return;this.withActive(()=>this.active.delete(requestId));}
  registerOwned(requestId:string){return new PreviewRegistration(this,requestId,this.register(requestId));}
}
export class PreviewRegistration implements Disposable{private released=false;constructor(readonly manager:ConceptRetrievalManager,readonly requestId:string,private readonly cancellation:CancellationSignal){}signal(){return this.cancellation;}[Symbol.dispose](){if(!this.released){this.released=true;this.manager.release(this.requestId);}}}
