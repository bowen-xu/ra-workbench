// Original catalog/fork.rs, c54f796: fork publication and replay use the same immutable Data owner.
import { CatalogError, CatalogMutationError, type ConversationForkRequest, type ConversationFork } from '@research-assistant/agent-core/conversation';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import { bindingKind, validateBinding, decode, summaryColumns, type SqliteConversationCatalog } from '../catalog.mts';
import * as creation from './creation.mts';
import { runWorker, status, workerFailure } from './mutation.mts';
import { readSnapshot, SnapshotExportError } from './export.mts';
import { PreparedFork } from './fork/publication.mts';

export { PreparedFork, forkIn } from './fork/publication.mts';

export function validateForkRequest(request: ConversationForkRequest): void {
  if (isNilUuid(request.child_id) || isNilUuid(request.parent_id) || request.child_id === request.parent_id || isNilUuid(request.through_turn_id)) {
    throw new CatalogError('InvalidInput');
  }
  validateBinding(request.binding);
}

function validateMutationRequest(request: ConversationForkRequest): void {
  try {
    validateForkRequest(request);
  } catch (cause) {
    if (!(cause instanceof CatalogError))
      throw cause;
    throw new CatalogMutationError(cause);
  }
}

export async function forkInEpoch(owner: SqliteConversationCatalog, request: ConversationForkRequest, expected: string) {
  validateMutationRequest(request);
  if (isNilUuid(expected)) {
    throw new CatalogMutationError(new CatalogError('InvalidInput'));
  }
  await runWorker(owner, request.child_id, false, 'fork-epoch-worker', 'fork_epoch_worker_failed', () => owner.connection.checkForkEpoch(request.child_id, expected));
  return fork(owner, request);
}

export async function fork(owner: SqliteConversationCatalog, request: ConversationForkRequest): Promise<ConversationFork> {
  validateMutationRequest(request);
  const operation = request.child_id;
  const original = await runWorker(owner, operation, false, 'fork-replay-worker', 'fork_replay_worker_failed', () => owner.connection.forkReplay(request));
  if (original !== null)
    return forkResult(owner, request);
  let saved;
  try {
    saved = await owner.run(db => replay(db, request));
  } catch (cause) {
    if (!(cause instanceof CatalogError))
      throw cause;
    throw cause.code === 'Unavailable' ? workerFailure(operation, false, 'fork-lookup', 'fork_lookup_unavailable') : new CatalogMutationError(cause);
  }
  if (saved !== null)
    return saved;
  let prepared;
  try {
    prepared = await prepareFork(owner, request);
  } catch (cause) {
    if (!(cause instanceof CatalogError))
      throw cause;
    throw cause.code === 'Unavailable' ? workerFailure(operation, false, 'fork-prepare', 'fork_prepare_unavailable') : new CatalogMutationError(cause);
  }
  const target = await forkTarget(owner, request, operation);
  await runWorker(owner, operation, true, 'fork-worker', 'fork_worker_result_unknown', () => owner.connection.forkConversation(prepared, target));
  return forkResult(owner, request);
}
/** A kind a package provides has its target confirmed by the package before the transaction, as the lookup inside it did for Core's own kinds. */
async function forkTarget(owner: SqliteConversationCatalog, request: ConversationForkRequest, operation: string): Promise<boolean> {
  try {
    return await creation.confirmTarget(owner, request.binding);
  } catch (cause) {
    if (!(cause instanceof CatalogError))
      throw cause;
    throw cause.code === 'Unavailable' ? workerFailure(operation, false, 'fork-prepare', 'fork_prepare_unavailable') : new CatalogMutationError(cause);
  }
}

export async function forkStatus(owner: SqliteConversationCatalog, request: ConversationForkRequest) {
  validateMutationRequest(request);
  return status(request.child_id, await runWorker(owner, request.child_id, false, 'fork-status-worker', 'fork_status_worker_failed', () => owner.connection.forkStatus(request)));
}

async function forkResult(owner: SqliteConversationCatalog, request: ConversationForkRequest): Promise<ConversationFork> {
  try {
    const value = await owner.run(db => replay(db, request));
    if (value === null)
      throw new CatalogError('NotFound');
    return value;
  } catch (cause) {
    if (!(cause instanceof CatalogError))
      throw cause;
    throw cause.code === 'Unavailable' ? workerFailure(request.child_id, true, 'fork-result-read', 'fork_result_unavailable') : new CatalogMutationError(cause);
  }
}

export async function prepareFork(owner: SqliteConversationCatalog, request: ConversationForkRequest): Promise<PreparedFork> {
  try {
    return await owner.workerRetention.spawn(async () => {
      let guard;
      try {
        guard = await owner.connection.lock();
      } catch {
        throw new CatalogError('Unavailable');
      }
      let saved;
      try {
        try {
          saved = await readSnapshot(guard.raw, request.parent_id);
        } catch (cause) {
          throw new CatalogError(cause instanceof SnapshotExportError && cause.code === 'NotFound' ? 'NotFound' : cause instanceof SnapshotExportError && cause.code === 'TooLarge' ? 'TooLarge' : cause instanceof SnapshotExportError && cause.code === 'Corrupt' ? 'Corrupt' : 'Unavailable');
        }
      } finally {
        await guard.close();
      }
      return PreparedFork.prepare(request, saved[0], saved[1]);
    });
  } catch (cause) {
    throw cause instanceof CatalogError ? cause : new CatalogError('Unavailable');
  }
}

export async function replay(db: Connection, request: ConversationForkRequest): Promise<ConversationFork | null> {
  try {
    const row = await db.get(`select ${summaryColumns} from agent_conversations where id=?1`, [request.child_id]);
    if (row === undefined)
      return null;
    const lineage = await db.get('select parent_id,through_turn_id,parent_end_seq,resource_kind,resource_id from agent_conversation_forks where child_id=?1', [request.child_id]);
    if (lineage === undefined || lineage.parent_id !== request.parent_id || lineage.through_turn_id !== request.through_turn_id || lineage.resource_kind !== bindingKind(request.binding.kind) || lineage.resource_id !== request.binding.resourceId) {
      throw new CatalogError('Conflict');
    }
    const end = BigInt(lineage.parent_end_seq as bigint);
    if (end <= 0n)
      throw new CatalogError('Corrupt');
    return {
      conversation: decode(row),
      parent_id: request.parent_id,
      through_turn_id: request.through_turn_id,
      parent_end_seq: end,
    };
  } catch (cause) {
    throw cause instanceof CatalogError ? cause : new CatalogError('Unavailable');
  }
}
