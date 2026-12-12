// Original workspace_proposal_commands: publication preserves a frozen review; never applies it.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { validatePath } from '@research-assistant/agent-core/workspace';
import { parse as parseUuid, stringify as stringifyUuid } from '../runtime/uuid.mts';
import type { AppStore } from '../storage/index.mts';
import { Version, VersionSerde, ReviewSerde, FileReviewSerde, changeFrom, contentFrom, type Review, type FileReview } from './workspace-review-commands.mts';
import { Scope, Confirmation, ConfirmationSerde, Error as CommandError, error } from './workspace-commands.mts';
import type { Binding } from './repository/execution-workspaces.mts';
import type { StoredChangeSet, ChangeSetStatus } from './repository/change-sets.mts';
import { WorkspaceSubmissionService } from './workspace-submission.mts';
import { latestBindingForScope } from './workspace-delivery-commands.mts';
import { WorkerRetention } from './repository/catalog/worker-retention.mts';

export interface ExpectedFile {
  path: string;
  before: Version | null;
  after: Version | null;
}
export const ExpectedFileSerde = defineSerde<ExpectedFile>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    path: { shape: { kind: 'string' } },
    before: { shape: { kind: 'option', item: { kind: 'ref', resolve: () => VersionSerde.shape } } },
    after: { shape: { kind: 'option', item: { kind: 'ref', resolve: () => VersionSerde.shape } } },
  },
});

export interface PublishRequest {
  binding: Confirmation;
  changes: readonly ExpectedFile[];
}
export const PublishRequestSerde = defineSerde<PublishRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    binding: { shape: { kind: 'ref', resolve: () => ConfirmationSerde.shape } },
    changes: { shape: { kind: 'array', item: { kind: 'ref', resolve: () => ExpectedFileSerde.shape } } },
  },
});

export interface ProposalRequest {
  conversationId: string;
  resourceId: string;
  proposalId: string;
}
export const ProposalRequestSerde = defineSerde<ProposalRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    resourceId: { shape: { kind: 'uuid' } },
    proposalId: { shape: { kind: 'uuid' } },
  },
});

export function validate(request: ProposalRequest): void {
  if ([request.conversationId, request.resourceId, request.proposalId].includes('00000000-0000-0000-0000-000000000000')) {
    throw new CommandError('InvalidInput');
  }
}

export interface ProposalFileRequest {
  proposal: ProposalRequest;
  path: string;
}
export const ProposalFileRequestSerde = defineSerde<ProposalFileRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    proposal: { shape: { kind: 'ref', resolve: () => ProposalRequestSerde.shape } },
    path: { shape: { kind: 'string' } },
  },
});

export interface ProposalReview {
  schemaVersion: number;
  proposalId: string;
  status: ChangeSetStatus;
  review: Review;
}
export const ProposalReviewSerde = defineSerde<ProposalReview>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    proposalId: { shape: { kind: 'uuid' } },
    status: {
      shape: {
        kind: 'enum',
        variants: [
          "pending",
          "rejected",
          "applying",
          "applied",
          "conflict",
          "recovery_required",
          "undone",
        ].map(name => ({
          name,
          unit: true,
          shape: { kind: 'unit' },
        })),
      },
    },
    review: { shape: { kind: 'ref', resolve: () => ReviewSerde.shape } },
  },
});

export interface ProposalFileReview {
  schemaVersion: number;
  proposalId: string;
  file: FileReview;
}
export const ProposalFileReviewSerde = defineSerde<ProposalFileReview>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    proposalId: { shape: { kind: 'uuid' } },
    file: { shape: { kind: 'ref', resolve: () => FileReviewSerde.shape } },
  },
});

export function confirmation(binding: Binding): Confirmation {
  return new Confirmation(new Scope(binding.conversation_id, binding.request_id, binding.resource_id, binding.context_snapshot_id), binding.turn_id, binding.lease_id, binding.manifest_hash);
}
export const project = (frozen: StoredChangeSet): ProposalReview => ({
  schemaVersion: 1,
  proposalId: frozen.id,
  status: frozen.status,
  review: {
    schemaVersion: 1,
    binding: confirmation(frozen.binding),
    changes: frozen.changes.map(changeFrom),
  },
});
const via = async <T,>(body: () => Promise<T>): Promise<T> => {
  try {
    return await body();
  } catch (cause) {
    throw error(cause);
  }
};

export async function read(store: AppStore, request: ProposalRequest): Promise<ProposalReview> {
  validate(request);
  return project(await via(() => WorkspaceSubmissionService.fromAppStore(store).reviewProposal(request.conversationId, request.resourceId, request.proposalId)));
}

export async function reject(store: AppStore, request: ProposalRequest): Promise<ProposalReview> {
  validate(request);
  return project(await via(() => WorkspaceSubmissionService.fromAppStore(store).rejectProposal(request.conversationId, request.resourceId, request.proposalId)));
}

export async function publish(store: AppStore, request: PublishRequest): Promise<ProposalReview> {
  const binding = request.binding.binding();
  if (request.changes.length === 0 || request.changes.length > 20000) {
    throw new CommandError('InvalidInput');
  }
  const expected = request.changes.map(file => {
    try {
      validatePath(file.path);
    } catch {
      throw new CommandError('InvalidInput');
    }
    return [file.path, file.before?.native() ?? null, file.after?.native() ?? null] as const;
  });
  const service = WorkspaceSubmissionService.fromAppStore(store);
  const live = await via(() => service.reviewWorkspaceBinding(binding));
  if (!ownedValueEqual(live.binding, binding) || live.changes.length !== expected.length || live.changes.some((actual, index) => {
    const [path, before, after] = expected[index]!;
    return actual.path !== path || !ownedValueEqual(actual.before, before) || !ownedValueEqual(actual.after, after);
  })) {
    throw new CommandError('Conflict');
  }
  const id = await via(() => service.publishWorkspaceChanges(binding, live.changes));
  return read(store, {
    conversationId: binding.conversation_id,
    resourceId: binding.resource_id,
    proposalId: id,
  });
}

export async function readFile(store: AppStore, request: ProposalFileRequest): Promise<ProposalFileReview> {
  validate(request.proposal);
  try {
    validatePath(request.path);
  } catch {
    throw new CommandError('InvalidInput');
  }
  const service = WorkspaceSubmissionService.fromAppStore(store);
  const scope = request.proposal;
  const frozen = await via(() => service.reviewProposal(scope.conversationId, scope.resourceId, scope.proposalId));
  const content = await via(() => service.reviewProposalFile(scope.conversationId, scope.resourceId, scope.proposalId, request.path));
  return {
    schemaVersion: 1,
    proposalId: scope.proposalId,
    file: {
      schemaVersion: 1,
      binding: confirmation(frozen.binding),
      change: changeFrom(content.change),
      before: content.before === null ? null : contentFrom(content.before),
      after: content.after === null ? null : contentFrom(content.after),
    },
  };
}

export async function latest(store: AppStore, scope: Scope): Promise<ProposalReview | null> {
  scope.validate();
  const retention = new WorkerRetention();
  let id: string | null;
  try {
    try {
      id = await retention.spawn(async () => {
        let db;
        try {
          db = await store.connection();
        } catch {
          throw new CommandError('Unavailable');
        }
        try {
          let exists;
          try {
            exists = await db.raw.get(SQL_WORKSPACE, [scope.conversationId, scope.requestId, scope.resourceId, scope.contextSnapshotId]);
          } catch {
            throw new CommandError('Unavailable');
          }
          if (!Boolean(Object.values(exists!)[0]))
            return null;
          const binding = await latestBindingForScope(db.raw, scope);
          let row;
          try {
            row = await db.raw.get(SQL_LATEST, [
              scope.conversationId,
              scope.resourceId,
              scope.requestId,
              scope.contextSnapshotId,
              binding.turnId,
              binding.leaseId,
              binding.manifestHash,
            ]);
          } catch {
            throw new CommandError('Unavailable');
          }
          if (row === undefined)
            return null;
          try {
            return stringifyUuid(parseUuid(String(row.id)));
          } catch {
            throw new CommandError('Conflict');
          }
        } finally {
          await db.close();
        }
      });
    } catch (cause) {
      if (cause instanceof CommandError)
        throw cause;
      throw new CommandError('Unavailable');
    }
  } finally {
    await retention[Symbol.asyncDispose]();
  }
  return id === null ? null : read(store, {
    conversationId: scope.conversationId,
    resourceId: scope.resourceId,
    proposalId: id,
  });
}

function supported(): void {
  if (process.platform !== 'darwin') {
    throw new CommandError('UnsupportedPlatform');
  }
}
export const agentRejectWorkspaceProposal = (store: AppStore, request: ProposalRequest) => {
  supported();
  return reject(store, request);
};
export const agentPublishWorkspaceProposal = (store: AppStore, request: PublishRequest) => {
  supported();
  return publish(store, request);
};
export const agentReviewWorkspaceProposal = (store: AppStore, request: ProposalRequest) => {
  supported();
  return read(store, request);
};
export const agentReviewWorkspaceProposalFile = (store: AppStore, request: ProposalFileRequest) => {
  supported();
  return readFile(store, request);
};
export const agentLatestWorkspaceProposal = (store: AppStore, request: Scope) => {
  supported();
  return latest(store, request);
};
const SQL_WORKSPACE = "select exists(select 1 from agent_execution_workspaces where conversation_id=?1 and request_id=?2 and resource_id=?3 and context_snapshot_id=?4)";
const SQL_LATEST = "select id from agent_change_sets where conversation_id=?1 and resource_id=?2 and request_id=?3 and context_snapshot_id=?4 and turn_id=?5 and lease_id=?6 and manifest_hash=?7 order by created_at desc,id desc limit 1";
