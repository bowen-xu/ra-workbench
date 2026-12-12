// Original core/agent/workspace.rs, c54f796: native non-Git working copies; host supplies authorized frozen bytes.
import { WorkspaceError } from '@research-assistant/agent-core/workspace';
import { InstructionReadError } from './instructions.mts';

export type LeaseErrorCode = 'Invalid' | 'Conflict' | 'ContentMismatch' | 'AmbiguousPatch' | 'Budget' | 'Incomplete' | 'Busy' | 'CleanupRequired' | 'Unauthorized' | 'Unavailable';
const messages: Readonly<Record<LeaseErrorCode, string>> = {
  Invalid: 'invalid workspace data',
  Conflict: 'workspace source or identity changed',
  ContentMismatch: 'target file content no longer matches the patch context',
  AmbiguousPatch: 'patch context matches multiple locations',
  Budget: 'workspace exceeds its limits',
  Incomplete: 'workspace preparation is incomplete',
  Busy: 'workspace is already owned by another operation',
  CleanupRequired: 'workspace preparation failed and cleanup requires retry',
  Unauthorized: 'workspace access is unauthorized',
  Unavailable: 'workspace storage is unavailable',
};

export class LeaseError extends Error {
  constructor(readonly code: LeaseErrorCode) {
    super(messages[code]);
    this.name = 'LeaseError';
  }
  static from(cause: unknown): LeaseError {
    if (cause instanceof LeaseError)
      return cause;
    if (cause instanceof WorkspaceError)
      return new LeaseError(cause.code);
    if (cause instanceof InstructionReadError) {
      return new LeaseError(cause.kind === 'Budget' ? 'Budget' : cause.kind === 'InvalidScope' ? 'Invalid' : 'Unavailable');
    }
    return new LeaseError('Unavailable');
  }
}
export * as storage from './workspace/storage.mts';
export * as sandbox from './workspace/sandbox.mts';
export * as objectStaging from './workspace/object-staging.mts';
export { version as fileVersion } from './workspace/tree.mts';
export { WorkspaceLease, WorkspaceStore, type StorageIdentity, type TextPatchOperation } from './workspace/lease.mts';
export type { ChangeContent, ChangeSide, ReviewContent, WorkspaceInput } from './workspace/lease.mts';
export { WorkspaceExecution } from './workspace/execution.mts';
export { ProposalObjects } from './workspace/objects.mts';
export { DiskError, DiskTarget } from './workspace/disk.mts';
export type { DiscardState } from './workspace/discard.mts';
