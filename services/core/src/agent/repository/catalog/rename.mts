// Original catalog/rename.rs, c54f796: CAS after typed receipt exclusion; mutation owns no clocks/effects.
import { CatalogError, validateRename, type RenameConversation, type RenameProof, type RenameStatus, type ConversationId } from '@research-assistant/agent-core/conversation';
import { rustTrim } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import { SqlMutationError, SqlImmediateFailure } from '../../../data-interface/sql-immediate/types.mts';
import type { SqliteConversationCatalog } from '../catalog.mts';
import { validateMutation, mutationError, proof, status, workerFailure } from './mutation.mts';

export async function renameOwned(owner: SqliteConversationCatalog, command: RenameConversation): Promise<RenameProof> {
  validateMutation(() => validateRename(command));
  let result;
  try {
    result = await owner.workerRetention.spawn(() => owner.connection.renameConversation(command));
  } catch (cause) {
    if (cause instanceof SqlImmediateFailure)
      throw mutationError(cause);
    throw workerFailure(command.operation_id, true, 'rename-worker', 'rename_worker_result_unknown');
  }
  return proof(command.id, result);
}

export async function inspectRename(owner: SqliteConversationCatalog, command: RenameConversation): Promise<RenameStatus> {
  validateMutation(() => validateRename(command));
  let result;
  try {
    result = await owner.workerRetention.spawn(() => owner.connection.renameStatus(command));
  } catch (cause) {
    if (cause instanceof SqlImmediateFailure)
      throw mutationError(cause);
    throw workerFailure(command.operation_id, false, 'rename-status-worker', 'rename_status_worker_failed');
  }
  return status(command.id, result);
}

export async function renameLegacyForTests(owner: SqliteConversationCatalog, id: ConversationId, expectedTitle: string, title: string) {
  if (owner.connection.logged())
    throw new CatalogError('InvalidInput');
  title = rustTrim(title);
  if (title === '' || [...title].length > 180 || title.includes('\0')) {
    throw new CatalogError('InvalidInput');
  }
  await owner.run(async (db) => {
    try {
      await db.exec('BEGIN IMMEDIATE');
      const row = await db.get('select title from agent_conversations where id=?1', [id]);
      if (row === undefined)
        throw new CatalogError('NotFound');
      if (row.title !== title) {
        if (row.title !== expectedTitle)
          throw new CatalogError('Conflict');
        await db.run("update agent_conversations set title=?1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?2", [title, id]);
      }
      await db.exec('COMMIT');
    } catch (cause) {
      try {
        await db.exec('ROLLBACK');
      } catch { }
      throw cause instanceof CatalogError ? cause : new CatalogError('Unavailable');
    }
  });
  return owner.read(id, null);
}

export async function checkRenameIn(db: Connection, command: RenameConversation): Promise<void> {
  try {
    validateRename(command);
    const row = await db.get('select title from agent_conversations where id=?1', [command.id]);
    if (row === undefined)
      throw new CatalogError('NotFound');
    if (row.title !== command.expected_title)
      throw new CatalogError('Conflict');
  } catch (cause) {
    throw cause instanceof CatalogError ? new SqlMutationError('Domain', cause) : new SqlMutationError('Sql', cause);
  }
}

export async function renameIn(db: Connection, command: RenameConversation, updatedAt: string): Promise<void> {
  await checkRenameIn(db, command);
  const title = rustTrim(command.title);
  if (title === command.expected_title)
    return;
  try {
    if (BigInt((await db.run('update agent_conversations set title=?1,updated_at=?2 where id=?3 and title=?4', [title, updatedAt, command.id, command.expected_title])).changes) !== 1n) {
      throw new CatalogError('Conflict');
    }
  } catch (cause) {
    throw cause instanceof CatalogError ? new SqlMutationError('Domain', cause) : new SqlMutationError('Sql', cause);
  }
}
