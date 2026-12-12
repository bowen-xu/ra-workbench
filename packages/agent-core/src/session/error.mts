// Original SessionError from agent-core/src/session.rs, Workbench c54f796.
import type { StoreError } from '../conversation/error.mts';
import type { ProjectionError } from '../protocol/projection-types.mts';

export class SessionError extends Error {
  readonly code: 'Storage' | 'Projection' | 'InvalidBatch' | 'RecoveryRequired';
  readonly original: StoreError | ProjectionError | null;
  constructor(code: SessionError['code'], original: StoreError | ProjectionError | null = null) {
    super(code === 'Storage' || code === 'Projection' ? original?.message : code === 'InvalidBatch' ? 'invalid session event batch' : 'session requires reopening after an unacknowledged write', original === null ? undefined : { cause: original });
    this.name = 'SessionError';
    this.code = code;
    this.original = original;
  }
}
