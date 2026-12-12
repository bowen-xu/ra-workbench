// Original workspace_delivery_commands: workspace-owned discovery and exact durable running proof.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { AppStore } from '../storage/index.mts';
import type { Connection } from '../storage/connection.mts';
import { Scope, ScopeSerde, Error as CommandError, confirmedScope, type Confirmation } from './workspace-commands.mts';
import type { ConfirmedWorkspace } from './repository/execution-workspaces.mts';
import type { Binding } from './repository/execution-workspaces.mts';
import type { ApplicationScope } from './repository/proposal-applications.mts';
import type { WorkspaceReview } from './workspace-submission/workspace/review.mts';
import type { CheckpointRecord } from './workspace-checkpoint-contracts.mts';
import { WorkspaceSubmissionService } from './workspace-submission.mts';
import { WorkerRetention } from './repository/catalog/worker-retention.mts';
import { Flow } from '../ai/structured-resource-validation/flow.mts';
import { reviewBinding } from './workspace-review-commands.mts';
import * as repository from './workspace-delivery-commands/repository.mts';

export const latestBindingForScope = (db: Connection, scope: Scope): Promise<Confirmation> => repository.latestForScope(db, scope);

export interface Request {
  resourceId: string;
  after: bigint | null;
  limit: number;
}
export const RequestSerde = defineSerde<Request>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    resourceId: { shape: { kind: 'uuid' } },
    after: { shape: { kind: 'option', item: { kind: 'u64' } } },
    limit: { shape: { kind: 'u8' } },
  },
});

export interface Entry {
  id: bigint;
  scope: Scope;
  turnId: string;
}
export const EntrySerde = defineSerde<Entry>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    id: { shape: { kind: 'u64' } },
    scope: { shape: { kind: 'ref', resolve: () => ScopeSerde.shape } },
    turnId: { shape: { kind: 'uuid' } },
  },
});

export interface Page {
  schemaVersion: number;
  resourceId: string;
  items: readonly Entry[];
  nextCursor: bigint | null;
}
export const PageSerde = defineSerde<Page>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    resourceId: { shape: { kind: 'uuid' } },
    items: { shape: { kind: 'array', item: EntrySerde.shape } },
    nextCursor: { shape: { kind: 'option', item: { kind: 'u64' } } },
  },
});

export interface Acknowledge {
  scope: Scope;
  turnId: string;
}
export const AcknowledgeSerde = defineSerde<Acknowledge>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    scope: { shape: { kind: 'ref', resolve: () => ScopeSerde.shape } },
    turnId: { shape: { kind: 'uuid' } },
  },
});
export const RunningProof = {
  Applied: 'Applied',
  Rejected: 'Rejected',
  Empty: 'Empty',
} as const;
export type RunningProof = typeof RunningProof[keyof typeof RunningProof];

async function retained<T>(body: () => Promise<T>): Promise<T> {
  const owner = new WorkerRetention();
  try {
    try {
      return await owner.spawn(body);
    } catch (cause) {
      if (cause instanceof CommandError)
        throw cause;
      throw new CommandError('Unavailable');
    }
  } finally {
    await owner[Symbol.asyncDispose]();
  }
}

export async function list(store: AppStore, request: Request): Promise<Page> {
  if (request.resourceId === '00000000-0000-0000-0000-000000000000' || request.after !== null && (request.after === 0n || request.after > 9007199254740991n) || request.limit < 1 || request.limit > 64) {
    throw new CommandError('InvalidInput');
  } // A resource the package does not confirm lists nothing, as the join on its own state used to leave nothing.
  const { resourceId } = request;
  const confirmed = await confirmedScope(store, request).catch((cause: unknown) => {
    if (cause instanceof CommandError && cause.kind === 'Denied')
      return null;
    throw cause;
  });
  if (confirmed === null) {
    return {
      schemaVersion: 1,
      resourceId,
      items: [],
      nextCursor: null,
    };
  }
  return retained(async () => {
    let db;
    try {
      db = await store.connection();
    } catch {
      throw new CommandError('Unavailable');
    }
    try {
      try {
        await db.raw.exec('begin');
      } catch {
        throw new CommandError('Unavailable');
      }
      try {
        const page = await repository.list(db.raw, request, confirmed);
        try {
          await db.raw.exec('commit');
        } catch {
          throw new CommandError('Unavailable');
        }
        return page;
      } finally {
        if (db.raw.inTransaction) {
          try {
            await db.raw.exec('rollback');
          } catch { }
        }
      }
    } finally {
      await db.close();
    }
  });
}

export async function acknowledge(store: AppStore, request: Acknowledge): Promise<void> {
  request.scope.validate();
  if (request.turnId === '00000000-0000-0000-0000-000000000000') {
    throw new CommandError('InvalidInput');
  } // One answer of the package serves the command's three transactions.
  const confirmed = await confirmedScope(store, request.scope);
  const settled = await retained(async () => {
    let db;
    try {
      db = await store.connection();
    } catch {
      throw new CommandError('Unavailable');
    }
    try {
      return await repository.settlementProven(db.raw, request, confirmed);
    } finally {
      await db.close();
    }
  });
  if (!settled) {
    if (process.platform !== 'darwin') {
      throw new CommandError('UnsupportedPlatform');
    }
    const binding = await retained(async () => {
      let db;
      try {
        db = await store.connection();
      } catch {
        throw new CommandError('Unavailable');
      }
      try {
        return await repository.latestBinding(db.raw, request);
      } finally {
        await db.close();
      }
    });
    const review = await reviewBinding(store, binding);
    if (review.binding.turnId !== request.turnId || review.changes.length !== 0) {
      throw new CommandError('Conflict');
    }
  }
  await retained(async () => {
    let db;
    try {
      db = await store.connection();
    } catch {
      throw new CommandError('Unavailable');
    }
    try {
      try {
        await db.raw.exec('begin immediate');
      } catch {
        throw new CommandError('Unavailable');
      }
      try {
        await repository.acknowledge(db.raw, request, !settled, confirmed);
        try {
          await db.raw.exec('commit');
        } catch {
          throw new CommandError('Unavailable');
        }
      } finally {
        if (db.raw.inTransaction) {
          try {
            await db.raw.exec('rollback');
          } catch { }
        }
      }
    } finally {
      await db.close();
    }
  });
}

export async function verifyRunning(store: AppStore, request: Acknowledge, deliveryId: string): Promise<RunningProof> {
  return verifyRunningInner(store, request, deliveryId, null, null);
}

export async function verifyRunningWithCall(store: AppStore, request: Acknowledge, deliveryId: string, providerCallId: string, binding: Binding): Promise<RunningProof> {
  if (providerCallId === '')
    throw new CommandError('InvalidInput');
  return verifyRunningInner(store, request, deliveryId, providerCallId, binding);
}

async function verifyRunningInner(store: AppStore, request: Acknowledge, deliveryId: string, providerCallId: string | null, binding: Binding | null): Promise<RunningProof> {
  request.scope.validate();
  if ([request.turnId, deliveryId].includes('00000000-0000-0000-0000-000000000000')) {
    throw new CommandError('InvalidInput');
  }
  const service = WorkspaceSubmissionService.fromAppStore(store);
  let review;
  try {
    review = binding === null ? await service.reviewWorkspace(request.scope.receipt(), request.scope.contextSnapshotId) : await service.reviewWorkspaceBinding(binding);
  } catch {
    throw new CommandError('RecoveryRequired');
  }
  if (review.binding.turn_id !== request.turnId || review.binding.conversation_id !== request.scope.conversationId || review.binding.request_id !== request.scope.requestId || review.binding.resource_id !== request.scope.resourceId || review.binding.context_snapshot_id !== request.scope.contextSnapshotId) {
    throw new CommandError('Conflict');
  }
  return retained(async () => {
    try {
      return await proofWithCheckpoints(store, request, review, deliveryId, providerCallId, async (db, scope, path) => {
        const read = store.workspaceCheckpointSource();
        if (read === null)
          throw Flow.original(new CommandError('RecoveryRequired'));
        try {
          return await read(db, scope.workspaceResource, path);
        } catch {
          throw Flow.original(new CommandError('RecoveryRequired'));
        }
      });
    } catch (cause) {
      if (Flow.isStatic(cause, (value): value is CommandError => value instanceof CommandError)) {
        throw cause.intoStatic();
      }
      throw cause;
    }
  });
}

export async function proofWithCheckpoints<P>(store: AppStore, request: Acknowledge, review: WorkspaceReview, deliveryId: string, providerCallId: string | null, readCheckpoint: (db: Connection, scope: ApplicationScope, path: string) => Promise<CheckpointRecord | null>): Promise<RunningProof> {
  const confirmed = await confirmedScope(store, request.scope);
  return proofTransactionWith(store, async (tx) => {
    const proof = await repository.runningProofWith(tx, request, review, deliveryId, (scope, path) => readCheckpoint(tx, scope, path), confirmed);
    if (providerCallId !== null) {
      try {
        await repository.bindRunningCall(tx, request, deliveryId, providerCallId);
      } catch (cause) {
        throw Flow.original(cause as CommandError);
      }
    }
    return proof;
  });
}

export async function proofTransaction<T>(store: AppStore, operation: (tx: Connection) => Promise<T>): Promise<T> {
  try {
    return await proofTransactionWith(store, async (tx) => {
      try {
        return await operation(tx);
      } catch (cause) {
        throw Flow.original(cause as CommandError);
      }
    });
  } catch (cause) {
    if (Flow.isStatic(cause, (value): value is CommandError => value instanceof CommandError)) {
      throw cause.intoStatic();
    }
    throw cause;
  }
}

export async function proofTransactionWith<T, P>(store: AppStore, operation: (tx: Connection) => Promise<T>): Promise<T> {
  let db;
  try {
    db = await store.connection();
  } catch {
    throw Flow.original(new CommandError('Unavailable'));
  }
  try {
    try {
      await db.raw.exec('begin immediate');
    } catch {
      throw Flow.original(new CommandError('Unavailable'));
    }
    let value: T;
    try {
      value = await operation(db.raw);
    } catch (cause) {
      let rolledBack = false;
      try {
        await db.raw.exec('rollback');
        rolledBack = !db.raw.inTransaction;
      } catch { }
      if (!rolledBack) {
        db.requireRecovery();
        throw Flow.original(new CommandError('RecoveryRequired'));
      }
      throw cause;
    }
    let committed = false;
    try {
      await db.raw.exec('commit');
      committed = !db.raw.inTransaction;
    } catch { }
    if (committed)
      return value;
    if (db.raw.inTransaction) {
      try {
        await db.raw.exec('rollback');
      } catch { }
    }
    db.requireRecovery();
    throw Flow.original(new CommandError('RecoveryRequired'));
  } finally {
    await db.close();
  }
}
export const confirmResultIn = (db: Connection, record: SubmissionRecord, providerCallId: string): Promise<void> => repository.confirmResult(db, record, providerCallId);
export const agentListWorkspaceFileDeliveries = list;
export const agentAcknowledgeWorkspaceFileDelivery = acknowledge;
// Same Core bindings used by the original in-module regression tests.
export { verifyRunningInner };
