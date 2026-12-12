// Original catalog/fork_origin.rs, c54f796: bounded lineage lookup validates indexed terminal envelopes.
import { parse as parseUuid, stringify as stringifyUuid } from '../../../runtime/uuid.mts';
import { CatalogError, type ConversationId, type ConversationBinding, type ConversationForkOrigin, type ConversationSummary } from '@research-assistant/agent-core/conversation';
import { decodeAgentEvent } from '@research-assistant/agent-core/protocol';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import { bindingKind, bindingTargetQuery, bindingTargetSql, validateBinding, decode, type SqliteConversationCatalog } from '../catalog.mts';
import * as creation from './creation.mts';

export async function readOrigin(owner: SqliteConversationCatalog, child: ConversationId, binding: ConversationBinding): Promise<ConversationForkOrigin | null> {
  if (isNilUuid(child))
    throw new CatalogError('InvalidInput');
  validateBinding(binding);
  const targetConfirmed = bindingTargetQuery(binding.kind) === undefined ? false : await creation.confirmTarget(owner, binding);
  return owner.run(async (db) => {
    try {
      await db.exec('BEGIN DEFERRED');
      try {
        const target = bindingTargetSql(binding.kind, targetConfirmed);
        if (target !== undefined && !(target === null ? true : Boolean((await db.get(target, [binding.resourceId]))?.present))) {
          throw new CatalogError('NotFound');
        }
        const childSummary = await boundSummary(db, child, binding);
        const row = await db.get('select parent_id,through_turn_id,parent_end_seq,resource_kind,resource_id from agent_conversation_forks where child_id=?1', [child]);
        if (row === undefined)
          return null;
        if (row.resource_kind !== bindingKind(binding.kind) || row.resource_id !== binding.resourceId) {
          throw new CatalogError('NotFound');
        }
        let parent: ConversationId;
        let turn: string;
        let end: bigint;
        try {
          parent = stringifyUuid(parseUuid(String(row.parent_id))) as ConversationId;
          turn = stringifyUuid(parseUuid(String(row.through_turn_id)));
          end = BigInt(row.parent_end_seq as bigint);
        } catch {
          throw new CatalogError('Corrupt');
        }
        if (parent === child || isNilUuid(parent) || isNilUuid(turn) || end <= 0n) {
          throw new CatalogError('Corrupt');
        }
        const parentSummary = await boundSummary(db, parent, binding);
        if (end > childSummary.durable_count || end > parentSummary.durable_count) {
          throw new CatalogError('Corrupt');
        }
        await validateBoundary(db, child, turn, end);
        await validateBoundary(db, parent, turn, end);
        return {
          parent: parentSummary,
          through_turn_id: turn,
          parent_end_seq: end,
        };
      } finally {
        if (db.inTransaction)
          await db.exec('ROLLBACK');
      }
    } catch (cause) {
      throw cause instanceof CatalogError ? cause : new CatalogError('Unavailable');
    }
  });
}

async function boundSummary(db: Connection, id: ConversationId, binding: ConversationBinding): Promise<ConversationSummary> {
  let row;
  try {
    row = await db.get('select id,title,archived,durable_count,created_at,updated_at,exists(select 1 from agent_internal_conversation_bindings internal where internal.conversation_id=c.id) as internal from agent_conversations c where id=?1 and exists(select 1 from agent_conversation_bindings b where b.conversation_id=c.id and b.resource_kind=?2 and b.resource_id=?3)', [id, bindingKind(binding.kind), binding.resourceId]);
  } catch {
    throw new CatalogError('Unavailable');
  }
  if (row === undefined)
    throw new CatalogError('NotFound');
  return decode(row);
}

async function validateBoundary(db: Connection, id: ConversationId, turn: string, end: bigint): Promise<void> {
  let row;
  try {
    row = await db.get('select case when length(cast(payload_json as blob))<=4096 then payload_json else null end as json from agent_items where conversation_id=?1 and ordinal=?2', [id, end - 1n]);
  } catch {
    throw new CatalogError('Unavailable');
  }
  if (row === undefined || typeof row.json !== 'string') {
    throw new CatalogError('Corrupt');
  }
  let event;
  try {
    event = decodeAgentEvent(row.json);
  } catch {
    throw new CatalogError('Corrupt');
  }
  const payload = event.payload();
  if (event.conversationId() !== id || event.seq() !== end || payload.type !== 'turnFinished' || payload.turnId !== turn) {
    throw new CatalogError('Corrupt');
  }
}
