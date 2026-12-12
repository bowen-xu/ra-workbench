// Original catalog/fork/legacy.rs, c54f796: explicit historical SQL fixture path, never production fallback.
import { CatalogError, type ConversationForkRequest } from '@research-assistant/agent-core/conversation';
import { SqlMutationError } from '../../../../data-interface/sql-immediate/types.mts';
import type { SqliteConversationCatalog } from '../../catalog.mts';
import { validateForkRequest, replay, prepareFork, forkIn } from '../fork.mts';

export async function forkLegacyForTests(owner: SqliteConversationCatalog, request: ConversationForkRequest) {
  if (owner.connection.logged())
    throw new CatalogError('InvalidInput');
  validateForkRequest(request);
  const old = await owner.run(db => replay(db, request));
  if (old !== null)
    return old;
  const prepared = await prepareFork(owner, request);
  return owner.run(async (db) => {
    try {
      await db.exec('BEGIN IMMEDIATE');
      const saved = await replay(db, request);
      if (saved !== null)
        return saved;
      try {
        await forkIn(db, prepared);
      } catch (cause) {
        if (cause instanceof SqlMutationError) {
          throw cause.kind === 'Domain' ? cause.original : new CatalogError('Unavailable');
        }
        throw cause;
      }
      const result = await replay(db, request);
      if (result === null)
        throw new CatalogError('Corrupt');
      await db.exec('COMMIT');
      return result;
    } finally {
      if (db.inTransaction)
        await db.exec('ROLLBACK');
    }
  });
}
