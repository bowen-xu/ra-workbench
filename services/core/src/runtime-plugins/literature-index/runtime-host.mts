// Original fixed Core host: manager/worker/reconciler share the same existing VectorAccess owner.
import type {EmbeddingAccess} from '../../ai/embedding.mts';
import type {AppStore} from '../../storage/index.mts';
import {VectorAccess} from '../../semantic-engine/index.mts';
import type {SemanticNamespace} from '../../semantic-engine/index.mts';
import {SemanticIndexError} from '../../ai/knowledge-contracts.mts';
import type {IndexInputV1} from '@research-assistant/workbench-backend-sdk/semantic-index/rules';
import type {PendingEmbeddingJob,ReconciliationCounts,ReconciliationRecord} from '@research-assistant/workbench-backend-sdk/semantic-index';
import type {LiteratureTraceService} from '../literature-trace/service.mts';
import type {IndexHost} from './host.mts';
import {IndexResources} from './resources.mts';
import * as execute from './execute.mts';
import {Error} from './failure.mts';
import {errorCode} from './manager.mts';
export class RuntimeIndexHost implements IndexHost{
  constructor(readonly owner:LiteratureTraceService,readonly store:AppStore,readonly key:string,readonly resources:IndexResources){}
  run(operation:execute.Operation){return execute.run(this.owner,this.store,this.key,this.resources,operation);}
  private async complete(operation:execute.Operation){if((await this.run(operation)).kind!=='Complete')throw Error.mismatch();}
  failJob(id:string,error:Error){return this.complete({kind:'Failed',id,code:this.errorCode(error),canceled:this.isCanceled(error)});}
  errorCode(cause:unknown):string{const error=Error.from(cause);switch(error.kind){case'Original':return errorCode(error.detail as SemanticIndexError);case'Rejected':case'Conflict':return'invalid_input';case'Native':return'native_plugin_failure';case'Boundary':return this.errorCode(error.boundary.failure.error);case'Unsettled':case'Need':return'storage_error';}}
  isCanceled(cause:unknown):boolean{const error=Error.from(cause);return error.kind==='Original'&&(error.detail as SemanticIndexError).kind==='Canceled'||error.kind==='Boundary'&&this.isCanceled(error.boundary.failure.error);}
  async decide(input:IndexInputV1){try{return(await this.owner.semanticIndexRule(this.key,input))[0];}catch(cause){throw Error.fromNative(cause);}}
  async open(relative:string,namespace:SemanticNamespace,dimension:bigint){try{return await new VectorAccess(this.store.semanticIndexDirectory()).open(relative,namespace,dimension);}catch(cause){throw Error.fromSemantic(SemanticIndexError.fromVector(cause));}}
  async prepareJob(embedding:EmbeddingAccess,id:string){const output=await this.run({kind:'Prepare',id,embedding});if(output.kind!=='Prepared')throw Error.mismatch();return output.value;}
  async loadAndMarkRunning(id:string){const output=await this.run({kind:'Running',id,lease:'semantic-index-worker'});if(output.kind!=='Running')throw Error.mismatch();return output.value;}
  ready(job:PendingEmbeddingJob,version:bigint,norm:number){return this.complete({kind:'Ready',job,version,norm});}
  interrupt(id:string){return this.complete({kind:'Interrupt',id});}
  async reconciliationTargets(){const output=await this.run({kind:'ReconciliationTargets'});if(output.kind!=='Targets')throw Error.mismatch();return output.value;}
  async completeWrite(record:ReconciliationRecord,version:bigint,norm:number){const retry=await this.run({kind:'Retry',id:record.representationId});if(retry.kind!=='Retry')throw Error.mismatch();const running=await this.run({kind:'Running',id:retry.summary.jobId,lease:'semantic-index-reconciler'});if(running.kind!=='Running')throw Error.mismatch();await this.ready(running.value,version,norm);}
  async repairMissing(record:ReconciliationRecord){const decision=await this.decide({stage:'repairState',status:record.status});if(decision.kind!=='flag')throw Error.mismatch();if(decision.value)await this.complete({kind:'MarkStale',record:structuredClone(record)});if((await this.run({kind:'Retry',id:record.representationId})).kind!=='Retry')throw Error.mismatch();}
  async finalize(id:string,status:string,counts:ReconciliationCounts,error:string|null){const output=await this.run({kind:'FinishReconciliation',id,status,counts,error});if(output.kind!=='Reconciled')throw Error.mismatch();return output.value;}
}
