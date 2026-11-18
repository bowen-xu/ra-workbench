// Original five statically composed App callbacks; runtime packages cannot construct another source.
import type {AppStore} from '../../storage/index.mts';
import type {Connection} from '../../storage/connection.mts';
import type {EmbeddingAccess} from '../../ai/embedding.mts';
import type {EmbeddingJobSummary,IndexGenerationSummary,ReconciliationSummary,SemanticIndexStatus} from '@research-assistant/workbench-backend-sdk/semantic-index';
import type {SemanticIndexManager} from './manager.mts';
export type ReconciliationFuture=Promise<ReconciliationSummary>;
export interface SemanticIndexSource{
 status(db:Connection):Promise<SemanticIndexStatus>;
 job(db:Connection,id:string):Promise<EmbeddingJobSummary>;
 retry(store:AppStore,embedding:EmbeddingAccess,manager:SemanticIndexManager,id:string):Promise<EmbeddingJobSummary>;
 rebuild(db:Connection,id:string):Promise<IndexGenerationSummary>;
 reconcile(store:AppStore,manager:SemanticIndexManager):ReconciliationFuture;
}
