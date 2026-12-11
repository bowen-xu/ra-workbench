import { controlledDatabasePath } from './paths.mts';
import { SemanticEngineVectorStore } from './semantic-engine-store.mts';
import type { SemanticNamespace } from '@research-assistant/semantic-engine-api';
export { VectorError } from './error.mts';
export type { SemanticNamespace, SemanticVectorRow, SemanticVectorSearchHit, SemanticVectorStore, StoredVectorMetadata, VectorWriteReceipt } from './model.mts';
export { SemanticEngineVectorStore, scheduleEngineIdleWarmup, validateRequiredEngine } from './semantic-engine-store.mts';

/** App composition selects the existing Core-owned derived-index root. */
export class VectorAccess {
  constructor(private readonly root: string) {}
  open(relative: string, namespace: SemanticNamespace, dimension: bigint): Promise<SemanticEngineVectorStore> {
    return SemanticEngineVectorStore.open(controlledDatabasePath(this.root, relative), namespace, dimension);
  }
}
