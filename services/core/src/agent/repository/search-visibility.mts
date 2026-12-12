// Original agent/repository/search_visibility.rs, c54f796: search metadata derived solely from authoritative rollback projection.
import { ConversationProjection, decodeAgentEvent, type AgentEvent } from '@research-assistant/agent-core/protocol';
import { ConversationId, type ConversationId as ConversationIdentity } from '@research-assistant/agent-core/conversation';
import type { Connection } from '../../storage/connection.mts';
import { integer } from './journal.mts';

const invalid = (): Error => new Error('Invalid query');

async function supported(db: Connection): Promise<boolean> {
  const exists = integer((await db.get("select exists(select 1 from sqlite_schema where type='table' and name='agent_rolled_back_turns') as present"))?.present) !== 0n;
  if (!exists && integer((await db.get('select coalesce(max(version),0) as version from schema_migrations'))?.version) >= 212n) {
    throw invalid();
  }
  return exists;
}

export async function recordRemovedIn(db: Connection, marker: AgentEvent, before: readonly string[], after: ConversationProjection): Promise<void> {
  if (!db.inTransaction)
    throw invalid();
  if (!await supported(db))
    return;
  if (marker.payload().type !== 'conversationRolledBack' || marker.conversationId() !== after.conversationId() || marker.seq() !== after.seq() || marker.seq() === 0n) {
    throw invalid();
  }
  const id = marker.conversationId(), ordinal = marker.seq() - 1n;
  for (const turn of before.filter(turn => after.turn(turn) === undefined)) {
    const previous = await db.get('select rollback_ordinal from agent_rolled_back_turns where conversation_id=?1 and turn_id=?2', [id, turn]);
    if (previous !== undefined) {
      if (integer(previous.rollback_ordinal) !== ordinal)
        throw invalid();
    } else {
      await db.run('insert into agent_rolled_back_turns(conversation_id,turn_id,rollback_ordinal) values(?1,?2,?3)', [id, turn, ordinal]);
    }
  }
}

export async function rebuildIn(db: Connection, conversation: ConversationIdentity): Promise<void> {
  if (!db.inTransaction)
    throw invalid();
  if (!await supported(db))
    return;
  const last = (await db.get("select max(ordinal) as ordinal from agent_journal_records where conversation_id=?1 and json_extract(payload_json,'$.payload.type')='conversationRolledBack'", [conversation]))?.ordinal;
  if (last === null)
    return;
  const end = integer(last);
  const state = new ConversationProjection(conversation);
  const rows = await db.all('select ordinal,payload_json from agent_items where conversation_id=?1 and ordinal<=?2 order by ordinal', [conversation, end]);
  for (const row of rows) {
    let event: AgentEvent;
    try {
      if (typeof row.payload_json !== 'string')
        throw invalid();
      event = decodeAgentEvent(row.payload_json);
    } catch {
      throw invalid();
    }
    if (event.seq() === 0n || event.seq() - 1n !== integer(row.ordinal)) {
      throw invalid();
    }
    const before = event.payload().type === 'conversationRolledBack' ? [...state.turnOrder()] : null;
    try {
      if (state.apply(event) !== 'applied')
        throw invalid();
    } catch {
      throw invalid();
    }
    if (before !== null)
      await recordRemovedIn(db, event, before, state);
  }
  if (state.seq() === 0n || state.seq() - 1n !== end)
    throw invalid();
}

export async function backfillIn(db: Connection): Promise<void> {
  if (!db.inTransaction || !await supported(db))
    throw invalid();
  const rows = await db.all("select distinct conversation_id from agent_journal_records where json_extract(payload_json,'$.payload.type')='conversationRolledBack' order by conversation_id");
  for (const row of rows) {
    if (typeof row.conversation_id !== 'string')
      throw invalid();
    let id: string;
    try {
      id = ConversationId.fromUuid(row.conversation_id);
    } catch {
      throw invalid();
    }
    await rebuildIn(db, id);
  }
}
