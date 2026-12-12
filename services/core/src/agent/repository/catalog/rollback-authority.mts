// Original catalog/rollback_authority.rs, c54f796: live resource authority is rechecked in the actual rewrite transaction.
import { CatalogError, type ConversationId, type ConversationBinding } from '@research-assistant/agent-core/conversation';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import { AuthorizeRollback, SqlImmediateFailure, SqlImmediateDiagnostic, SqlAuthorizationError, type SqlImmediateStatus } from '../../../data-interface/sql-immediate/types.mts';
import { bindingKind, bindingTargetQuery, bindingTargetSql, validateBinding, type SqliteConversationCatalog } from '../catalog.mts';
import { BINDING_KIND } from '../../binding-kinds.mts';
import { confirmBindingTarget, SessionKindFailure } from '../../session-kinds.mts';

export class AuthorizationError extends Error {
  constructor(readonly kind: 'Domain' | 'Data', readonly original: CatalogError | SqlImmediateFailure) {
    super(kind, { cause: original });
  }
  static from(error: SqlImmediateFailure): AuthorizationError {
    return error.kind === 'Domain' ? new AuthorizationError('Domain', error.reason as CatalogError) : new AuthorizationError('Data', error);
  }
}

export async function readRollbackAuthorizationStatus(owner: SqliteConversationCatalog, command: AuthorizeRollback): Promise<SqlImmediateStatus> {
  try {
    return await owner.workerRetention.spawn(() => owner.connection.rollbackAuthorizationStatus(command));
  } catch (cause) {
    if (cause instanceof SqlImmediateFailure)
      throw AuthorizationError.from(cause);
    throw new AuthorizationError('Data', new SqlImmediateFailure('Unavailable', SqlImmediateDiagnostic.forOperation(command.operationId, undefined, 'authorization-status-worker', 'authorization_status_worker_failed')));
  }
}
/** A kind a package provides has its target confirmed by the package before the transaction, as the lookup inside it did for Core's own kinds. */
async function confirmedTarget(owner: SqliteConversationCatalog, request: string, binding: ConversationBinding): Promise<boolean> {
  try {
    return await confirmBindingTarget(owner.sessionKinds(), binding, owner.contextSources());
  } catch (cause) {
    if (cause instanceof SessionKindFailure && cause.kind === 'unbound') {
      throw new AuthorizationError('Domain', new CatalogError('NotFound'));
    }
    throw cause instanceof SessionKindFailure ? new AuthorizationError('Data', new SqlImmediateFailure('Unavailable', SqlImmediateDiagnostic.forOperation(request, undefined, 'authorize-worker', 'rollback_authority_target_unconfirmed'))) : cause;
  }
}

export async function authorizeRollback(owner: SqliteConversationCatalog, id: ConversationId, request: string, binding: ConversationBinding): Promise<void> {
  if (isNilUuid(id) || isNilUuid(request)) {
    throw new AuthorizationError('Domain', new CatalogError('InvalidInput'));
  }
  try {
    validateBinding(binding);
  } catch (cause) {
    if (!(cause instanceof CatalogError))
      throw cause;
    throw new AuthorizationError('Domain', cause);
  }
  const command = new AuthorizeRollback(request, id, binding);
  const target = await confirmedTarget(owner, request, binding);
  try {
    await owner.workerRetention.spawn(() => owner.connection.authorizeRollback(command, target));
  } catch (cause) {
    if (cause instanceof SqlImmediateFailure)
      throw AuthorizationError.from(cause);
    throw new AuthorizationError('Data', new SqlImmediateFailure('Unknown', SqlImmediateDiagnostic.forOperation(request, undefined, 'authorization-worker', 'authorization_worker_result_unknown')));
  }
}

export async function authorizeIn(db: Connection, command: AuthorizeRollback, targetConfirmed: boolean): Promise<void> {
  try {
    const id = command.conversationId;
    const request = command.operationId;
    const binding = command.binding;
    if (isNilUuid(id) || isNilUuid(request))
      throw new CatalogError('InvalidInput');
    validateBinding(binding);
    const bound = (await db.get('select exists(select 1 from agent_conversations c join agent_conversation_bindings b on b.conversation_id=c.id where c.id=?1 and c.archived=0 and b.resource_kind=?2 and b.resource_id=?3) as present', [id, bindingKind(binding.kind), binding.resourceId]))?.present;
    const target = bindingTargetSql(binding.kind, targetConfirmed);
    const available = target === undefined ? targetConfirmed : target === null ? true : Boolean((await db.get(target, [binding.resourceId]))?.present);
    if (!bound || !available)
      throw new CatalogError('NotFound');
    const prior = await db.get('select conversation_id,resource_kind,resource_id from agent_rollback_authority where request_id=?1', [request]);
    if (prior !== undefined && (prior.conversation_id !== id || prior.resource_kind !== bindingKind(binding.kind) || prior.resource_id !== binding.resourceId)) {
      throw new CatalogError('Conflict');
    }
    if (prior === undefined) {
      await db.run('insert into agent_rollback_authority(request_id,conversation_id,resource_kind,resource_id) values (?1,?2,?3,?4)', [request, id, bindingKind(binding.kind), binding.resourceId]);
    }
  } catch (cause) {
    throw cause instanceof SqlAuthorizationError ? cause : new SqlAuthorizationError(cause instanceof CatalogError ? 'Domain' : 'Sql', cause);
  }
}

export async function recheckIn(db: Connection, id: string, request: string): Promise<void> {
  try {
    if (!(await db.get("select exists(select 1 from sqlite_master where type='table' and name='agent_rollback_authority') as present"))?.present) {
      return;
    }
    const saved = await db.get('select conversation_id,resource_kind,resource_id from agent_rollback_authority where request_id=?1', [request]);
    if (saved === undefined)
      return;
    if (typeof saved.resource_id !== 'string')
      throw new CatalogError('Unavailable');
    if (saved.conversation_id !== id)
      throw new CatalogError('Conflict');
    if (!BINDING_KIND.test(String(saved.resource_kind))) {
      throw new CatalogError('Corrupt');
    }
    const kind = String(saved.resource_kind);
    const bound = (await db.get('select exists(select 1 from agent_conversation_bindings where conversation_id=?1 and resource_kind=?2 and resource_id=?3) as present', [id, bindingKind(kind), saved.resource_id]))?.present;
    const target = bindingTargetQuery(kind);
    const live = target === undefined || Boolean((await db.get(target, [saved.resource_id]))?.present);
    if (!bound || !live)
      throw new CatalogError('NotFound');
  } catch (cause) {
    throw cause instanceof CatalogError ? cause : new CatalogError('Unavailable');
  }
}

export async function authorizeRollbackLegacyForTests(owner: SqliteConversationCatalog, id: ConversationId, request: string, binding: ConversationBinding): Promise<void> {
  if (owner.connection.logged())
    throw new CatalogError('InvalidInput');
  return owner.run(async (db) => {
    try {
      await db.exec('BEGIN IMMEDIATE');
      try {
        await authorizeIn(db, new AuthorizeRollback(request, id, binding), false);
      } catch (cause) {
        throw cause instanceof SqlAuthorizationError && cause.kind === 'Domain' ? cause.original : new CatalogError('Unavailable');
      }
      await db.exec('COMMIT');
    } finally {
      if (db.inTransaction)
        await db.exec('ROLLBACK');
    }
  });
}
