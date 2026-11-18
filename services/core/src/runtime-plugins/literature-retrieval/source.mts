// The two original private App callbacks, not a generic plugin API.
import type {AppStore} from '../../storage/index.mts';
import type {Connection} from '../../storage/connection.mts';
import type {EmbeddingAccess} from '../../ai/embedding.mts';
import type {CancellationSignal} from '../../ai/provider/cancellation.mts';
import type {ConceptRetrievalPreview,ConceptRetrievalPreviewDraft} from '@research-assistant/workbench-backend-sdk/concept-retrieval';
export type RetrievalPreviewFuture=Promise<ConceptRetrievalPreview>;
export interface RetrievalPreviewSource{preview(store:AppStore,embedding:EmbeddingAccess,draft:ConceptRetrievalPreviewDraft,signal:CancellationSignal):RetrievalPreviewFuture;read(db:Connection,trace:string):Promise<ConceptRetrievalPreview>}
