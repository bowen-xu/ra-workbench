// Original fixed stage port, retained only for the real worker/reconciler and RuntimeIndexHost caller.
import type {EmbeddingAccess,PreparedEmbedding} from '../../ai/embedding.mts';
import type {SemanticNamespace,SemanticVectorStore} from '../../semantic-engine/index.mts';
import type {PendingEmbeddingJob,ReconciliationCounts,ReconciliationGeneration,ReconciliationRecord,ReconciliationSummary} from '@research-assistant/workbench-backend-sdk/semantic-index';
import type {IndexInputV1,IndexDecisionV1} from '@research-assistant/workbench-backend-sdk/semantic-index/rules';
export interface IndexHost{
  errorCode(error:unknown):string;isCanceled(error:unknown):boolean;
  decide(input:IndexInputV1):Promise<IndexDecisionV1>;
  open(relative:string,namespace:SemanticNamespace,dimension:bigint):Promise<SemanticVectorStore>;
  prepareJob(embedding:EmbeddingAccess,id:string):Promise<readonly[PendingEmbeddingJob,PreparedEmbedding]>;
  loadAndMarkRunning(id:string):Promise<PendingEmbeddingJob>;
  ready(job:PendingEmbeddingJob,version:bigint,norm:number):Promise<void>;
  interrupt(id:string):Promise<void>;
  reconciliationTargets():Promise<readonly ReconciliationGeneration[]>;
  completeWrite(record:ReconciliationRecord,version:bigint,norm:number):Promise<void>;
  repairMissing(record:ReconciliationRecord):Promise<void>;
  finalize(id:string,status:string,counts:ReconciliationCounts,error:string|null):Promise<ReconciliationSummary>;
}
