import assert from 'node:assert/strict';
import sqlite3 from '@appthreat/sqlite3';
import type {LegacyAgentReference} from './sqlite-baseline-reference.mts';

type Connection = Awaited<ReturnType<typeof sqlite3.open>>;

/** Port of storage's v212 transaction adapter, using the original public projection. */
export async function backfillRollbackVisibility(database: Connection, agent: LegacyAgentReference): Promise<void> {
  assert.ok(await database.get("select name from sqlite_master where name='agent_rolled_back_turns'"));
  const conversations = await database.all(`select distinct conversation_id from agent_journal_records
    where json_extract(payload_json,'$.payload.type')='conversationRolledBack' order by conversation_id`);
  for (const row of conversations) {
    assert.equal(typeof row.conversation_id, 'string');
    const conversationId = String(row.conversation_id);
    const latest = await database.get(`select max(ordinal) as ordinal from agent_journal_records
      where conversation_id=? and json_extract(payload_json,'$.payload.type')='conversationRolledBack'`, conversationId);
    assert.ok(latest && (typeof latest.ordinal === 'number' || typeof latest.ordinal === 'bigint'));
    const last = BigInt(latest.ordinal);
    let state = agent.createAgentConversationProjection(conversationId);
    for await (const stored of database.iterate(`select ordinal,payload_json from agent_items
      where conversation_id=? and ordinal<=? order by ordinal`, conversationId, last)) {
      assert.equal(typeof stored.payload_json, 'string');
      const encoded: unknown = JSON.parse(String(stored.payload_json));
      const event = agent.decodeAgentEvent(encoded);
      const ordinal = BigInt(stored.ordinal as number | bigint);
      const sequence = eventSequence(event);
      assert.equal(sequence - 1n, ordinal);
      const before = projectionSnapshot(state);
      const rollback = eventType(event) === 'conversationRolledBack';
      state = agent.applyAgentEvents(state, [event]);
      const after = projectionSnapshot(state);
      assert.equal(BigInt(after.seq), sequence);
      assert.equal(after.seq, before.seq + 1);
      if (rollback) {
        for (const turnId of before.turnOrder.filter(id => !after.turnOrder.includes(id))) {
          const previous = await database.get('select rollback_ordinal from agent_rolled_back_turns where conversation_id=? and turn_id=?',
            conversationId, turnId);
          if (previous) assert.equal(BigInt(previous.rollback_ordinal as number | bigint), ordinal);
          else await database.run('insert into agent_rolled_back_turns values (?,?,?)', conversationId, turnId, ordinal);
        }
      }
    }
    assert.equal(BigInt(projectionSnapshot(state).seq) - 1n, last);
  }
}

function projectionSnapshot(value: unknown): {seq: number; turnOrder: string[]} {
  assert.ok(typeof value === 'object' && value !== null && 'seq' in value && 'turnOrder' in value);
  assert.ok(typeof value.seq === 'number' && Number.isSafeInteger(value.seq));
  assert.ok(Array.isArray(value.turnOrder) && value.turnOrder.every(item => typeof item === 'string'));
  return {seq: value.seq, turnOrder: value.turnOrder};
}

function eventSequence(value: unknown): bigint {
  assert.ok(typeof value === 'object' && value !== null && 'seq' in value);
  assert.ok(typeof value.seq === 'number' && Number.isSafeInteger(value.seq) && value.seq > 0);
  return BigInt(value.seq);
}

function eventType(value: unknown): string {
  assert.ok(typeof value === 'object' && value !== null && 'payload' in value
    && typeof value.payload === 'object' && value.payload !== null && 'type' in value.payload);
  assert.equal(typeof value.payload.type, 'string');
  return String(value.payload.type);
}
