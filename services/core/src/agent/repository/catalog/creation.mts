// Original catalog/creation.rs, c54f796: complete creation plus host association in the Data-owned transaction.
import { CatalogError, CatalogMutationError, validateCreateBound, type CreateBoundConversation, type CreateBoundProof, type CreateBoundStatus, type ConversationId, type ConversationBinding } from '@research-assistant/agent-core/conversation';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import { SqlMutationError, SqlImmediateFailure } from '../../../data-interface/sql-immediate/types.mts';
import { bindingKind, bindingTargetSql, validateBinding, summaryColumns, decode, type SqliteConversationCatalog } from '../catalog.mts';
import { confirmBindingTarget, SessionKindFailure } from '../../session-kinds.mts';
import { validateMutation, mutationError, proof, status, workerFailure } from './mutation.mts';

export async function createOwned(owner: SqliteConversationCatalog, command: CreateBoundConversation): Promise<CreateBoundProof> {
  validateMutation(() => validateCreateBound(command));
  const target = await confirmTarget(owner, command.binding);
  let result;
  try {
    result = await owner.workerRetention.spawn(() => owner.connection.createBoundConversation(command, target));
  } catch (cause) {
    if (cause instanceof SqlImmediateFailure)
      throw mutationError(cause);
    throw workerFailure(command.operation_id, true, 'create-bound-worker', 'create_bound_worker_result_unknown');
  }
  return proof(command.id, result);
}

export async function inspectCreation(owner: SqliteConversationCatalog, command: CreateBoundConversation): Promise<CreateBoundStatus> {
  validateMutation(() => validateCreateBound(command));
  let result;
  try {
    result = await owner.workerRetention.spawn(() => owner.connection.boundConversationCreationStatus(command));
  } catch (cause) {
    if (cause instanceof SqlImmediateFailure)
      throw mutationError(cause);
    throw workerFailure(command.operation_id, false, 'create-bound-status-worker', 'create_bound_status_worker_failed');
  }
  return status(command.id, result);
}

export async function checkCreateBoundTargetIn(db: Connection, command: CreateBoundConversation, targetConfirmed: boolean): Promise<void> {
  try {
    validateCreateBound(command);
  } catch (cause) {
    throw new SqlMutationError('Domain', cause);
  }
  try {
    const query = bindingTargetSql(command.binding.kind, targetConfirmed);
    if (!(query === undefined ? targetConfirmed : query === null ? true : Boolean((await db.get(query, [command.binding.resourceId]))?.present))) {
      throw new SqlMutationError('Domain', new CatalogError('NotFound'));
    }
  } catch (cause) {
    throw cause instanceof SqlMutationError ? cause : new SqlMutationError('Sql', cause);
  }
}

export async function checkCreateBoundIn(db: Connection, command: CreateBoundConversation, targetConfirmed: boolean): Promise<void> {
  await checkCreateBoundTargetIn(db, command, targetConfirmed);
  try {
    const exists = (await db.get('select exists(select 1 from agent_conversations where id=?1) as present', [command.id]))?.present;
    if (exists && !(await db.get('select exists(select 1 from agent_conversation_bindings where conversation_id=?1 and resource_kind=?2 and resource_id=?3) as present', [command.id, bindingKind(command.binding.kind), command.binding.resourceId]))?.present) {
      throw new SqlMutationError('Domain', new CatalogError('Conflict'));
    }
  } catch (cause) {
    throw cause instanceof SqlMutationError ? cause : new SqlMutationError('Sql', cause);
  }
}

export async function createBoundIn(db: Connection, command: CreateBoundConversation, at: string, targetConfirmed: boolean): Promise<void> {
  await checkCreateBoundIn(db, command, targetConfirmed);
  try {
    if (!(await db.get('select exists(select 1 from agent_conversations where id=?1) as present', [command.id]))?.present) {
      await db.run("insert into agent_conversations(id,title,created_at,updated_at) values (?1,'新对话',?2,?2)", [command.id, at]);
      await db.run('insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id,created_at) values (?1,?2,?3,?4)', [command.id, bindingKind(command.binding.kind), command.binding.resourceId, at]);
    }
  } catch (cause) {
    throw new SqlMutationError('Sql', cause);
  }
}

export async function createBoundLegacyForTests(owner: SqliteConversationCatalog, id: ConversationId, binding: ConversationBinding) {
  if (owner.connection.logged() || isNilUuid(id)) {
    throw new CatalogError('InvalidInput');
  }
  validateBinding(binding);
  const target = await confirmTarget(owner, binding);
  return owner.run(async (db) => {
    try {
      await db.exec('BEGIN IMMEDIATE');
      const query = bindingTargetSql(binding.kind, target);
      if (!(query === undefined ? target : query === null ? true : Boolean((await db.get(query, [binding.resourceId]))?.present))) {
        throw new CatalogError('NotFound');
      }
      let row = await db.get(`select ${summaryColumns} from agent_conversations where id=?1`, [id]);
      if (row !== undefined) {
        if (!(await db.get('select exists(select 1 from agent_conversation_bindings where conversation_id=?1 and resource_kind=?2 and resource_id=?3) as present', [id, bindingKind(binding.kind), binding.resourceId]))?.present) {
          throw new CatalogError('Conflict');
        }
      } else {
        await db.run("insert into agent_conversations(id,title) values (?1,'新对话')", [id]);
        await db.run('insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,?2,?3)', [id, bindingKind(binding.kind), binding.resourceId]);
        row = await db.get(`select ${summaryColumns} from agent_conversations where id=?1`, [id]);
      }
      if (row === undefined)
        throw new CatalogError('Unavailable');
      const summary = decode(row);
      await db.exec('COMMIT');
      return summary;
    } catch (cause) {
      try {
        await db.exec('ROLLBACK');
      } catch { }
      throw cause instanceof CatalogError ? cause : new CatalogError('Unavailable');
    }
  });
}
/** Whether a resource of a kind a package provides may be bound: the package's answer,
 * asked before the transaction takes its connection. Core's own kinds are looked up in
 * the transaction instead and answer false. The package's `unbound` is a target that does
 * not exist; anything else, and a kind without a provider, leave the catalog unavailable. */
export async function confirmTarget(owner: SqliteConversationCatalog, binding: ConversationBinding): Promise<boolean> {
  try {
    return await confirmBindingTarget(owner.sessionKinds(), binding, owner.contextSources());
  } catch (cause) {
    throw cause instanceof SessionKindFailure && cause.kind === 'unbound' ? new CatalogError('NotFound') : new CatalogError('Unavailable');
  }
}
