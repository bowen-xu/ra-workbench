// Original catalog/activity.rs, c54f796: lifecycle tags only; no writer is opened for activity.
import { parse as parseUuid, stringify as stringifyUuid } from '../../../runtime/uuid.mts';
import { CatalogError, type ConversationBinding } from '@research-assistant/agent-core/conversation';
import { bindingKind, validateBinding, type SqliteConversationCatalog } from '../catalog.mts';

export interface ConversationActivity {
  readonly id: string;
  readonly internal: boolean;
}

export async function activity(owner: SqliteConversationCatalog, binding: ConversationBinding | null): Promise<ConversationActivity[]> {
  if (binding !== null)
    validateBinding(binding);
  return owner.run(async (db) => {
    let rows;
    try {
      rows = await db.all("select c.id,exists(select 1 from agent_internal_conversation_bindings b where b.conversation_id=c.id) as internal from agent_conversations c where c.archived=0 and (?1 is null or exists(select 1 from agent_conversation_bindings b where b.conversation_id=c.id and b.resource_kind=?1 and b.resource_id=?2)) and (select json_extract(i.payload_json,'$.payload.type') from agent_items i where i.conversation_id=c.id and json_extract(i.payload_json,'$.payload.type') in ('turnStarted','turnFinished') order by i.ordinal desc limit 1)='turnStarted' order by c.id", [binding === null ? null : bindingKind(binding.kind), binding?.resourceId ?? null]);
    } catch {
      throw new CatalogError('Unavailable');
    }
    return rows.map(row => {
      let id;
      try {
        id = stringifyUuid(parseUuid(String(row.id)));
      } catch {
        throw new CatalogError('Corrupt');
      }
      return { id, internal: Boolean(row.internal) };
    });
  });
}
