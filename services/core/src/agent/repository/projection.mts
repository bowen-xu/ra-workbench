// Original agent/repository/projection.rs, c54f796: read-only projection over the same authoritative Agent journal.
import { ConversationProjection, decodeAgentEvent, type TurnOutcome } from '@research-assistant/agent-core/protocol';
import type { ConversationId } from '@research-assistant/agent-core/conversation';
import type { Connection } from '../../storage/connection.mts';
import { integer } from './journal.mts';

export async function readTurnOutcome(db: Connection, conversation: ConversationId, turn: string): Promise<TurnOutcome | null> {
  if (integer((await db.get("select exists(select 1 from sqlite_master where type in ('table','view') and name='agent_items') as present"))?.present) === 0n) {
    return null;
  }
  const projection = new ConversationProjection(conversation);
  for (const row of await db.all('select payload_json from agent_items where conversation_id=?1 order by ordinal', [conversation])) {
    try {
      if (typeof row.payload_json !== 'string')
        throw new Error();
      projection.apply(decodeAgentEvent(row.payload_json));
    } catch {
      throw new Error('Invalid query');
    }
  }
  return projection.turn(turn)?.outcome ?? null;
}
