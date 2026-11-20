// Original paper_migration/event_intent.rs, c54f796: claim-time source evidence never permits prefix resume.
import {createHash} from 'node:crypto';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {integer as sqlInteger} from '../../storage/sql-values.mts';
import {ownedValueEqual} from '@research-assistant/agent-core/primitives';
import {EventPayloadSerde, type EventPayload} from '@research-assistant/agent-core/protocol';
import type {AppStore} from '../../storage/index.mts';
import type {Connection} from '../../storage/connection.mts';
import {withConnection, LegacySessionSerde, LegacyTurnSerde, type LegacySession, type LegacyTurn} from '../paper-migration.mts';
import {turnPayloads} from './events.mts';
import {Error} from './error.mts';
const TurnsSerde = defineSerde<readonly LegacyTurn[]>({kind: 'array', item: {kind: 'ref', resolve: () => LegacyTurnSerde.shape}}), PayloadsSerde = defineSerde<readonly EventPayload[]>({kind: 'array', item: EventPayloadSerde.shape});
export function sourceHash(session: string, turns: string): string {const sessionBytes = Buffer.from(session), turnsBytes = Buffer.from(turns), sessionLength = Buffer.alloc(8), turnsLength = Buffer.alloc(8); sessionLength.writeBigUInt64LE(BigInt(sessionBytes.length)); turnsLength.writeBigUInt64LE(BigInt(turnsBytes.length)); return createHash('sha256').update('agent-legacy-source-v1\0').update(sessionLength).update(sessionBytes).update(turnsLength).update(turnsBytes).digest('hex');}
const hash = (text: string): string => createHash('sha256').update(text).digest('hex');
export async function insert(tx: Connection, paper: string, legacy: string, id: string, session: LegacySession, turns: readonly LegacyTurn[], payloads: readonly EventPayload[]): Promise<void> {
  let encoded, sessionJson, turnsJson;
  try {encoded = Buffer.from(PayloadsSerde.encode(payloads)).toString('utf8'); sessionJson = Buffer.from(LegacySessionSerde.encode(session)).toString('utf8'); turnsJson = Buffer.from(TurnsSerde.encode(turns)).toString('utf8');} catch {throw new Error('Corrupt');}
  let epoch; try {epoch = (await tx.get(SQL_EPOCH, []))?.epoch; if (typeof epoch !== 'string') throw new Error('Unavailable');} catch {throw new Error('Unavailable');}
  let changed; try {changed = (await tx.run(SQL_INSERT_INTENT, [id, paper, legacy, epoch, sessionJson, turnsJson, sourceHash(sessionJson, turnsJson), BigInt(payloads.length), encoded, hash(encoded)])).changes;} catch {throw new Error('Unavailable');} if (changed !== 1) throw new Error('Unavailable');
}
export async function validateIfPresent(store: AppStore, paper: string, legacy: string, id: string, payloads: readonly EventPayload[]): Promise<readonly [LegacySession, readonly LegacyTurn[]] | null> {
  return withConnection(store, async db => {
    let stored; try {stored = await db.get(SQL_READ_INTENT, [id]);} catch {throw new Error('Unavailable');}
    let required; try {const row = await db.get(SQL_INTENT_REQUIRED, [id, paper, legacy]); if (row === undefined) throw new Error('Corrupt'); required = sqlInteger(row.event_intent_required) !== 0n;} catch {throw new Error('Corrupt');}
    if (stored === undefined) {if (required) throw new Error('Corrupt'); return null;} if (!required) throw new Error('Corrupt');
    let epoch; try {epoch = (await db.get(SQL_CURRENT_EPOCH, []))?.epoch; if (typeof epoch !== 'string') throw new Error('Unavailable');} catch {throw new Error('Unavailable');}
    if (typeof stored.paper_id !== 'string' || typeof stored.legacy_session_id !== 'string' || typeof stored.epoch !== 'string' || typeof stored.session_json !== 'string' || typeof stored.turns_json !== 'string' || typeof stored.source_sha256 !== 'string' || typeof stored.payloads_json !== 'string' || typeof stored.payloads_sha256 !== 'string') throw new Error('Unavailable');
    if (stored.paper_id !== paper || stored.legacy_session_id !== legacy || stored.epoch !== epoch || stored.payloads_sha256 !== hash(stored.payloads_json) || stored.source_sha256 !== sourceHash(stored.session_json, stored.turns_json)) throw new Error('Corrupt');
    let saved, session, turns, count;
    try {saved = PayloadsSerde.decode(Buffer.from(stored.payloads_json)); session = LegacySessionSerde.decode(Buffer.from(stored.session_json)); turns = TurnsSerde.decode(Buffer.from(stored.turns_json)); count = sqlInteger(stored.event_count);} catch {throw new Error('Corrupt');}
    const derived = turns.flatMap(turn => turnPayloads(session.id, turn));
    if (session.id !== legacy || session.status === 'active' || !ownedValueEqual(derived, saved) || BigInt(saved.length) !== count) throw new Error('Corrupt');
    if (!ownedValueEqual(saved, payloads)) throw new Error('Conflict');
    return [session, turns];
  });
}

// Fixed original query bytes, materialized from the corresponding original Rust string literals.
const SQL_EPOCH = "select epoch from data_runtime_state where singleton=1";
const SQL_INSERT_INTENT = "insert into agent_legacy_event_intents(conversation_id,paper_id,legacy_session_id,epoch,session_json,turns_json,source_sha256,event_count,payloads_json,payloads_sha256) values(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)";
const SQL_READ_INTENT = "select paper_id,legacy_session_id,epoch,session_json,turns_json,source_sha256,event_count,payloads_json,payloads_sha256 from agent_legacy_event_intents where conversation_id=?1";
const SQL_INTENT_REQUIRED = "select event_intent_required from agent_paper_reading_history_migrations where conversation_id=?1 and paper_id=?2 and legacy_session_id=?3";
const SQL_CURRENT_EPOCH = "select epoch from data_runtime_state where singleton=1";
