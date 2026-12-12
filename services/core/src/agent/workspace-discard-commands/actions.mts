// Original workspace_discard_commands/actions.rs: exact reviewed inventory and retained operation.
import { createHash, randomUUID } from 'node:crypto';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { AppStore } from '../../storage/index.mts';
import type { AgentSessionService } from '../service.mts';
import { ReviewSerde, changeFrom, type Review } from '../workspace-review-commands.mts';
import { Error as CommandError, error as workspaceError, type Scope } from '../workspace-commands.mts';
import { WorkspaceError } from '../workspace-submission/workspace.mts';
import { LeaseError } from '../workspace.mts';
import { WorkspaceSubmissionService } from '../workspace-submission.mts';
import { changesSerde } from '../repository/change-sets.mts';
import * as discard from '../repository/execution-workspaces/discard.mts';
import { DiscardConfirmation, DiscardConfirmationSerde, lookup, type Recovery } from '../workspace-discard-commands.mts';

export interface Preview {
  schemaVersion: number;
  confirmation: DiscardConfirmation;
  review: Review;
}
export const PreviewSerde = defineSerde<Preview>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    confirmation: { shape: { kind: 'ref', resolve: () => DiscardConfirmationSerde.shape } },
    review: { shape: ReviewSerde.shape },
  },
});

function error(cause: unknown): CommandError {
  if (!(cause instanceof WorkspaceError))
    throw cause;
  if (cause.kind === 'Lease') {
    if (!(cause.original instanceof LeaseError))
      throw cause;
    if (cause.original.code === 'Busy' || cause.original.code === 'Conflict') {
      return new CommandError(cause.original.code);
    }
  }
  return workspaceError(cause);
}

export async function preview(store: AppStore, scope: Scope): Promise<Preview> {
  scope.validate();
  if (await lookup(store, scope) !== null) {
    throw new CommandError('RecoveryRequired');
  }
  let reviewed;
  try {
    reviewed = await WorkspaceSubmissionService.fromAppStore(store).reviewWorkspace(scope.receipt(), scope.contextSnapshotId);
  } catch (cause) {
    throw error(cause);
  }
  let inventoryHash;
  try {
    inventoryHash = createHash('sha256').update(changesSerde.encode(reviewed.changes)).digest('hex');
  } catch {
    throw new CommandError('Unavailable');
  }
  const confirmation = DiscardConfirmation.from(new discard.Request(randomUUID(), reviewed.binding, reviewed.baseline.identity.environment_id, inventoryHash));
  return {
    schemaVersion: 1,
    review: {
      schemaVersion: 1,
      binding: confirmation.binding,
      changes: reviewed.changes.map(changeFrom),
    },
    confirmation,
  };
}

export async function execute(store: AppStore, sessions: AgentSessionService, request: DiscardConfirmation): Promise<Recovery> {
  const native = request.native();
  const saved = await lookup(store, request.binding.scope);
  if (saved !== null && !ownedValueEqual(saved.confirmation.native(), native)) {
    throw new CommandError('Conflict');
  }
  try {
    await sessions.discardWorkspace(WorkspaceSubmissionService.fromAppStore(store), native);
  } catch (cause) {
    throw error(cause);
  }
  return {
    schemaVersion: 1,
    confirmation: request,
    state: 'complete',
  };
}

function supported(): void {
  if (process.platform !== 'darwin') {
    throw new CommandError('UnsupportedPlatform');
  }
}
export const agentPreviewWorkspaceDiscard = (store: AppStore, request: Scope) => {
  supported();
  return preview(store, request);
};
export const agentDiscardWorkspace = (store: AppStore, sessions: AgentSessionService, request: DiscardConfirmation) => {
  supported();
  return execute(store, sessions, request);
};
