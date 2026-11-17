export type { SemanticNamespace, SemanticVectorRow, SemanticVectorSearchHit, StoredVectorMetadata,
  VectorWriteReceipt } from '@research-assistant/semantic-engine-api';
import type { SemanticVectorRow, SemanticVectorSearchHit, StoredVectorMetadata, VectorWriteReceipt } from '@research-assistant/semantic-engine-api';

/** The original Core port; exact host integers remain bigint. */
export interface SemanticVectorStore {
  ensureReady(): Promise<bigint>;
  upsert(row: SemanticVectorRow): Promise<VectorWriteReceipt>;
  contains(rowId: string, inputSha256: string): Promise<boolean>;
  listMetadata(): Promise<readonly StoredVectorMetadata[]>;
  search(query: readonly number[], limit: bigint): Promise<readonly SemanticVectorSearchHit[]>;
  delete(rowId: string): Promise<bigint>;
}
