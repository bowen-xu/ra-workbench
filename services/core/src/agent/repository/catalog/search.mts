// Original catalog/search.rs + byte-preserved search.sql, c54f796: literal bounded search of visible normalized messages.
import { readFile } from 'node:fs/promises';
import { parse as parseUuid, stringify as stringifyUuid } from '../../../runtime/uuid.mts';
import { CatalogError, type ConversationSearchQuery, type ConversationSearchPage } from '@research-assistant/agent-core/conversation';
import { isNilUuid, rustTrim } from '@research-assistant/agent-core/primitives';
import { bindingKind, validateBinding, decode, type SqliteConversationCatalog } from '../catalog.mts';

function parseIdentity(value: unknown): string | null {
  if (value === null)
    return null;
  try {
    const id = stringifyUuid(parseUuid(String(value)));
    if (isNilUuid(id))
      throw new Error();
    return id;
  } catch {
    throw new CatalogError('Corrupt');
  }
}

export async function search(owner: SqliteConversationCatalog, query: ConversationSearchQuery): Promise<ConversationSearchPage> {
  const term = rustTrim(query.term), scope = query.scope;
  if (term === '' || [...term].length > 200 || term.includes('\0') || scope.limit === 0 || scope.limit > 100) {
    throw new CatalogError('InvalidInput');
  }
  if (scope.binding !== null)
    validateBinding(scope.binding);
  const sql = await readFile(new URL('./search.sql', import.meta.url), 'utf8');
  return owner.run(async (db) => {
    let rows;
    try {
      rows = await db.all(sql, [
        scope.archived ? 1 : 0,
        scope.before?.created_at ?? null,
        scope.before?.id ?? null,
        scope.limit + 1,
        scope.binding === null ? null : bindingKind(scope.binding.kind),
        scope.binding?.resourceId ?? null,
        term,
        scope.internal ? 1 : 0,
      ]);
    } catch {
      throw new CatalogError('Unavailable');
    }
    const hits = rows.map(row => {
      const [id, title, archived, durable_count, created_at, updated_at, internal, excerpt, item, turn, ordinal, completed] = Object.values(row);
      const conversation = decode({
        id,
        title,
        archived,
        durable_count,
        created_at,
        updated_at,
        internal,
      });
      let start_seq: bigint | null = null;
      if (ordinal !== null) {
        try {
          const n = BigInt(ordinal as bigint);
          if (n < 0n || n >= 0xffffffffffffffffn || n + 1n > conversation.durable_count) {
            throw new Error();
          }
          start_seq = n + 1n;
        } catch {
          throw new CatalogError('Corrupt');
        }
      }
      return {
        conversation,
        excerpt: String(excerpt),
        item_id: parseIdentity(item),
        turn_id: parseIdentity(turn),
        start_seq,
        completed: Boolean(completed),
      };
    });
    const more = hits.length > scope.limit;
    hits.length = Math.min(hits.length, scope.limit);
    const last = hits.at(-1);
    return {
      hits,
      next: more && last !== undefined ? { id: last.conversation.id, created_at: last.conversation.created_at } : null,
    };
  });
}
