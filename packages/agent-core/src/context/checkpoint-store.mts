// Original storage-neutral checkpoint port/defaults, context/checkpoint_store.rs, c54f796.
import type { ContextCheckpoint } from './checkpoint.mts';
import { contextPersistenceDiagnosticText } from '../model/types.mts';
import type { ContextPersistenceDiagnostic } from '../model/types.mts';

export type CheckpointInstallation = {
  readonly kind: 'installed';
} | {
  readonly kind: 'alreadyInstalled';
  readonly active: boolean;
};
const MESSAGES = {
  Unavailable: 'context checkpoint storage unavailable',
  Invalid: 'context checkpoint is invalid or corrupt',
  Conflict: 'context checkpoint history or active window changed',
  Inactive: 'context checkpoint task is no longer active',
  Canceled: 'context checkpoint installation canceled',
} as const;

export class CheckpointStoreError extends Error {
  constructor(readonly code: keyof typeof MESSAGES | 'PersistenceDiagnostic', readonly diagnostic?: ContextPersistenceDiagnostic) {
    super(code === 'PersistenceDiagnostic' && diagnostic !== undefined ? contextPersistenceDiagnosticText(diagnostic) : MESSAGES[code as keyof typeof MESSAGES]);
    this.name = 'CheckpointStoreError';
  }
}
export type CheckpointStoreFuture<T> = Promise<T>;
export abstract class ContextCheckpointStore {
  async takePendingSessionStart(_conversationId: string): Promise<ContextCheckpoint | null> {
    return null;
  }
  abstract readActive(conversationId: string): Promise<ContextCheckpoint | null>;
  install(checkpoint: ContextCheckpoint): Promise<CheckpointInstallation> {
    return this.installAt(checkpoint, checkpoint.source_watermark);
  }
  abstract installAt(checkpoint: ContextCheckpoint, expectedRevision: bigint): Promise<CheckpointInstallation>;
}
