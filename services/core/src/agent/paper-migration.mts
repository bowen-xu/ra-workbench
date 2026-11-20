import * as sqlValues from '../storage/sql-values.mts';
// Original agent/paper_migration.rs, c54f796: idempotently replay durable legacy messages, never infer.
import {randomUUID} from 'node:crypto';
import {defineSerde, normalizeUuid, type Shape} from '@research-assistant/workbench-backend-sdk/serde';
import {toI64} from '@research-assistant/workbench-backend-sdk/integers';
import {ownedValueEqual, rustTrim} from '@research-assistant/agent-core/primitives';
import {decodeAgentEvent, EventPayloadSerde, type EventPayload} from '@research-assistant/agent-core/protocol';
import type {AppStore} from '../storage/index.mts';
import type {Connection} from '../storage/connection.mts';
import type {SqliteConversationCatalog} from './repository/catalog.mts';
import type {AgentSessionService} from './service.mts';
import {Error} from './paper-migration/error.mts';
import {turnPayloads} from './paper-migration/events.mts';
import {persistLegacyMetadata, preparePendingRenameTitle} from './paper-migration/metadata.mts';
import {prepareLegacySubmissions} from './paper-migration/submissions.mts';
import * as eventIntent from './paper-migration/event-intent.mts';
import * as creation from './paper-migration/creation.mts';
import * as rename from './paper-migration/rename.mts';
import * as archive from './paper-migration/archive.mts';
export {Error};
export {ErrorSerde} from './paper-migration/error.mts';
export interface Request {paperId: string}
export const RequestSerde = defineSerde<Request>({kind: 'struct', denyUnknown: true, fields: {paperId: {shape: {kind: 'string'}}}});
export interface Response {schemaVersion: number; migratedCount: number; skippedCount: number}
export const ResponseSerde = defineSerde<Response>({kind: 'struct', denyUnknown: false, fields: {schemaVersion: {shape: {kind: 'u8'}}, migratedCount: {shape: {kind: 'u32'}}, skippedCount: {shape: {kind: 'u32'}}}});
export interface LegacySession {id: string; title: string; status: string; context_snapshot_id: string | null; attachment_ids_json: string; parse_run_ids_json: string; bootstrap_kind: string; source_workflow_id: string | null; source_workflow_revision: bigint | null; bootstrap_messages_json: string; bootstrap_hash: string | null; created_at: string; updated_at: string}
export interface LegacyTurn {id: string; ordinal: bigint; user_message: string; assistant_message: string; messages_json: string; provider_id: string; model_id: string; reasoning_effort: string | null; status: string; input_tokens: bigint | null; output_tokens: bigint | null; input_hash: string | null; output_hash: string | null; context_window_tokens: bigint | null; context_window_source: string | null; error_code: string | null; error_message: string | null; raw_request_json: string | null; raw_response_json: string | null; created_at: string; finished_at: string | null}
const string: Shape = {kind: 'string'}, optionalString: Shape = {kind: 'option', item: string}, optionalInteger: Shape = {kind: 'option', item: {kind: 'i64'}};
export const LegacySessionSerde = defineSerde<LegacySession>({kind: 'struct', denyUnknown: false, fields: {id: {shape: string}, title: {shape: string}, status: {shape: string}, context_snapshot_id: {shape: optionalString}, attachment_ids_json: {shape: string}, parse_run_ids_json: {shape: string}, bootstrap_kind: {shape: string}, source_workflow_id: {shape: optionalString}, source_workflow_revision: {shape: optionalInteger}, bootstrap_messages_json: {shape: string}, bootstrap_hash: {shape: optionalString}, created_at: {shape: string}, updated_at: {shape: string}}});
export const LegacyTurnSerde = defineSerde<LegacyTurn>({kind: 'struct', denyUnknown: false, fields: {id: {shape: string}, ordinal: {shape: {kind: 'i64'}}, user_message: {shape: string}, assistant_message: {shape: string}, messages_json: {shape: string}, provider_id: {shape: string}, model_id: {shape: string}, reasoning_effort: {shape: optionalString}, status: {shape: string}, input_tokens: {shape: optionalInteger}, output_tokens: {shape: optionalInteger}, input_hash: {shape: optionalString}, output_hash: {shape: optionalString}, context_window_tokens: {shape: optionalInteger}, context_window_source: {shape: optionalString}, error_code: {shape: optionalString}, error_message: {shape: optionalString}, raw_request_json: {shape: optionalString}, raw_response_json: {shape: optionalString}, created_at: {shape: string}, finished_at: {shape: optionalString}}});
export const agentMigratePaperReadingHistory = (store: AppStore, catalog: SqliteConversationCatalog, sessions: AgentSessionService, request: Request): Promise<Response> => migrate(store, catalog, sessions, request);
export async function migrate(store: AppStore, catalog: SqliteConversationCatalog, sessions: AgentSessionService, request: Request): Promise<Response> {
  const paper = rustTrim(request.paperId); if (paper === '' || Buffer.byteLength(paper) > 256 || paper.includes('\0')) throw new Error('InvalidInput');
  let legacy; try {legacy = await loadLegacy(store, paper);} catch {throw new Error('Unavailable');} let migratedCount = 0, skippedCount = 0;
  for (const session of legacy) {if (await migrateSession(store, catalog, sessions, paper, session)) migratedCount++; else skippedCount++;}
  return {schemaVersion: 1, migratedCount, skippedCount};
}
export async function withConnection<T>(store: AppStore, operation: (db: Connection) => Promise<T>): Promise<T> {let guard; try {guard = await store.connection();} catch {throw new Error('Unavailable');} try {return await operation(guard.raw);} finally {await guard.close();}}
/** Same legacy transaction scope; typed receipt migration is deliberately not invented here. */
export async function inTransaction<T>(store: AppStore, operation: (tx: Connection) => Promise<T>): Promise<T> {return withConnection(store, async tx => {try {await tx.exec('BEGIN IMMEDIATE');} catch {throw new Error('Unavailable');} try {const value = await operation(tx); try {await tx.exec('COMMIT');} catch {throw new Error('Unavailable');} return value;} catch (cause) {try {await tx.exec('ROLLBACK');} catch {/* Original Transaction drop cleanup. */} throw cause;}});}
export const loadLegacy = (store: AppStore, paper: string): Promise<LegacySession[]> => withConnection(store, db => loadLegacyIn(db, paper));
export async function loadLegacyIn(db: Connection, paper: string): Promise<LegacySession[]> {
  const rows = await db.all(SQL_LOAD_SESSIONS, [paper]);
  return rows.map(row => ({
    id: sqlValues.text(row.id),
    title: sqlValues.text(row.title),
    status: sqlValues.text(row.status),
    context_snapshot_id: sqlValues.optionalText(row.context_snapshot_id),
    attachment_ids_json: sqlValues.text(row.attachment_ids_json),
    parse_run_ids_json: sqlValues.text(row.parse_run_ids_json),
    bootstrap_kind: sqlValues.text(row.bootstrap_kind),
    source_workflow_id: sqlValues.optionalText(row.source_workflow_id),
    source_workflow_revision: sqlValues.optionalInteger(row.source_workflow_revision),
    bootstrap_messages_json: sqlValues.text(row.bootstrap_messages_json),
    bootstrap_hash: sqlValues.optionalText(row.bootstrap_hash),
    created_at: sqlValues.text(row.created_at),
    updated_at: sqlValues.text(row.updated_at)
  }));
}
export const loadTurns = (store: AppStore, session: string): Promise<LegacyTurn[]> => withConnection(store, db => loadTurnsIn(db, session));
export async function loadTurnsIn(db: Connection, session: string): Promise<LegacyTurn[]> {
  const rows = await db.all(SQL_LOAD_TURNS, [session]);
  return rows.map(row => ({
    id: sqlValues.text(row.id),
    ordinal: sqlValues.integer(row.ordinal),
    user_message: sqlValues.text(row.user_message),
    assistant_message: sqlValues.text(row.assistant_message),
    messages_json: sqlValues.text(row.messages_json),
    provider_id: sqlValues.text(row.provider_id),
    model_id: sqlValues.text(row.model_id),
    reasoning_effort: sqlValues.optionalText(row.reasoning_effort),
    status: sqlValues.text(row.status),
    input_tokens: sqlValues.optionalInteger(row.input_tokens),
    output_tokens: sqlValues.optionalInteger(row.output_tokens),
    input_hash: sqlValues.optionalText(row.input_hash),
    output_hash: sqlValues.optionalText(row.output_hash),
    context_window_tokens: sqlValues.optionalInteger(row.context_window_tokens),
    context_window_source: sqlValues.optionalText(row.context_window_source),
    error_code: sqlValues.optionalText(row.error_code),
    error_message: sqlValues.optionalText(row.error_message),
    raw_request_json: sqlValues.optionalText(row.raw_request_json),
    raw_response_json: sqlValues.optionalText(row.raw_response_json),
    created_at: sqlValues.text(row.created_at),
    finished_at: sqlValues.optionalText(row.finished_at)
  }));
}
export async function migrateSession(store: AppStore, catalog: SqliteConversationCatalog, sessions: AgentSessionService, paper: string, original: LegacySession): Promise<boolean> {
  let turns; try {turns = await loadTurns(store, original.id);} catch {throw new Error('Unavailable');}
  const payloads = turns.flatMap(turn => turnPayloads(original.id, turn)), expected = BigInt(payloads.length);
  let existing; try {existing = await withConnection(store, db => db.get(SQL_MAPPING, [paper, original.id]));} catch {throw new Error('Unavailable');}
  if (existing === undefined && original.status === 'active') return false;
  if (existing !== undefined) {
    let storedCount; try {storedCount = sqlValues.integer(existing.expected_event_count);} catch {throw new Error('Unavailable');} if (storedCount !== expected) throw new Error('Conflict');
    let id; try {id = normalizeUuid(sqlValues.text(existing.conversation_id));} catch {throw new Error('Corrupt');}
    const frozen = await eventIntent.validateIfPresent(store, paper, original.id, id, payloads), [legacy, sourceTurns] = frozen ?? [original, turns];
    if (existing.status === 'complete') {if (!await journalMatches(store, id, payloads)) throw new Error('Conflict'); await prepareLegacySubmissions(store, paper, legacy, sourceTurns, id); await persistLegacyMetadata(store, paper, legacy, sourceTurns, id); return false;}
    let summary; try {summary = await catalog.read(id, null);} catch {throw new Error('Unavailable');}
    let durable; try {durable = toI64(summary.durable_count);} catch {throw new Error('Corrupt');}
    if (durable === storedCount) {
      let owner; try {owner = await sessions.holdLegacyFinalization(id, summary.durable_count);} catch {throw new Error('Unavailable');} using held = owner;
      if (!await journalMatches(store, id, payloads)) throw new Error('Conflict');
      const title = await preparePendingRenameTitle(store, paper, legacy, sourceTurns, id, payloads); if (title === null) return false;
      await creation.apply(catalog, id, paper); await rename.apply(catalog, id, title); await prepareLegacySubmissions(store, paper, legacy, sourceTurns, id); await archive.apply(store, catalog, id);
      try {await markComplete(store, paper, legacy.id, id, storedCount);} catch {throw new Error('Unavailable');} return false;
    }
    if (durable !== 0n || storedCount === 0n) throw new Error('Conflict');
    const title = await preparePendingRenameTitle(store, paper, legacy, sourceTurns, id, payloads); if (title === null) return false;
    await creation.apply(catalog, id, paper); await rename.apply(catalog, id, title); await prepareLegacySubmissions(store, paper, legacy, sourceTurns, id);
    try {await sessions.open(id);} catch {throw new Error('Unavailable');} let owner; try {owner = await sessions.commitFreshLegacyImport(id, payloads);} catch {throw new Error('Unavailable');} using held = owner;
    await archive.apply(store, catalog, id); try {await markComplete(store, paper, legacy.id, id, storedCount);} catch {throw new Error('Unavailable');} return true;
  }
  const id = randomUUID();
  await reserveMapping(store, paper, original.id, id, expected, [original, turns, payloads]);
  try {await creation.apply(catalog, id, paper);} catch (cause) {if (cause instanceof Error && cause.kind === 'Mutation' && cause.mutation?.kind === 'Domain') try {await releaseMapping(store, paper, original.id, id);} catch {/* Original definite rejection permits best-effort release only. */} throw cause;}
  const title = await preparePendingRenameTitle(store, paper, original, turns, id, payloads); if (title === null) return false;
  await rename.apply(catalog, id, title); await prepareLegacySubmissions(store, paper, original, turns, id);
  try {await sessions.open(id);} catch {throw new Error('Unavailable');} let owner; try {owner = await sessions.commitFreshLegacyImport(id, payloads);} catch {throw new Error('Unavailable');} using held = owner;
  await archive.apply(store, catalog, id); try {await markComplete(store, paper, original.id, id, expected);} catch {throw new Error('Unavailable');} return true;
}
export async function reserveMapping(store: AppStore, paper: string, legacyId: string, conversation: string, expected: bigint, original: readonly [LegacySession, readonly LegacyTurn[], readonly EventPayload[]] | null): Promise<void> {
  await inTransaction(store, async tx => {
    if (original !== null) {const [session, turns, payloads] = original; if (session.id !== legacyId || BigInt(payloads.length) !== expected || !ownedValueEqual(turns.flatMap(turn => turnPayloads(legacyId, turn)), payloads)) throw new Error('Corrupt'); let current, currentTurns; try {current = (await loadLegacyIn(tx, paper)).find(row => row.id === legacyId); currentTurns = await loadTurnsIn(tx, legacyId);} catch {throw new Error('Unavailable');} if (current === undefined || current.status === 'active' || !ownedValueEqual(current, session) || !ownedValueEqual(currentTurns, turns)) throw new Error('Conflict');}
    try {await tx.run(SQL_INSERT_CONVERSATION, [conversation]); await tx.run(SQL_INSERT_BINDING, [conversation, paper]); await tx.run(SQL_INSERT_MAPPING, [paper, legacyId, conversation, expected]);} catch {throw new Error('Unavailable');}
    if (original !== null) {let changed; try {changed = (await tx.run(SQL_REQUIRE_EVENT_INTENT, [conversation, paper, legacyId])).changes;} catch {throw new Error('Unavailable');} if (changed !== 1) throw new Error('Unavailable'); await eventIntent.insert(tx, paper, legacyId, conversation, original[0], original[1], original[2]);}
  });
}
export async function releaseMapping(store: AppStore, paper: string, legacyId: string, conversation: string): Promise<void> {await inTransaction(store, async tx => {const changed = (await tx.run(SQL_RELEASE_MAPPING, [paper, legacyId, conversation])).changes; if (changed === 1) {await tx.run(SQL_RELEASE_BINDING, [conversation, paper]); await tx.run(SQL_RELEASE_CONVERSATION, [conversation]);}});}
export async function markComplete(store: AppStore, paper: string, legacyId: string, conversation: string, expected: bigint): Promise<void> {await withConnection(store, async db => {if ((await db.run(SQL_MARK_COMPLETE, [paper, legacyId, conversation, expected])).changes !== 1) throw new Error('Unavailable');});}
export async function journalMatches(store: AppStore, conversation: string, expected: readonly EventPayload[]): Promise<boolean> {
  return withConnection(store, async db => {
    let rows; try {rows = await db.all(SQL_READ_JOURNAL, [conversation]);} catch {throw new Error('Unavailable');} let count = 0;
    for (const row of rows) {const wanted = expected[count]; if (wanted === undefined) return false; let ordinal, version; try {ordinal = sqlValues.integer(row.ordinal); version = sqlValues.integer(row.schema_version); if (typeof row.payload_json !== 'string') throw new Error('Unavailable');} catch {throw new Error('Unavailable');} if (ordinal !== BigInt(count) || version !== 1n) return false;
      let envelope = false, payload = false;
      try {const event = decodeAgentEvent(row.payload_json); envelope = event.seq() === BigInt(count + 1) && event.conversationId() === conversation && ownedValueEqual(event.payload(), wanted);} catch {/* Original fallback permits a bare legacy EventPayload. */}
      try {payload = ownedValueEqual(EventPayloadSerde.decode(Buffer.from(row.payload_json)), wanted);} catch {/* A malformed payload never satisfies reconciliation. */}
      if (!envelope && !payload) return false; count++;
    }
    return count === expected.length;
  });
}

// Fixed original query bytes, materialized from the corresponding original Rust string literals.
const SQL_LOAD_SESSIONS = "select id, title, status, context_snapshot_id, attachment_ids_json, parse_run_ids_json,\n                bootstrap_kind, source_workflow_id, source_workflow_revision,\n                bootstrap_messages_json, bootstrap_hash, created_at, updated_at\n         from paper_ai_reading_sessions where paper_id = ?1 order by created_at, id";
const SQL_LOAD_TURNS = "select id, ordinal, user_message, assistant_message, messages_json, provider_id, model_id,\n                reasoning_effort, status, input_tokens, output_tokens, input_hash, output_hash,\n                context_window_tokens, context_window_source, error_code, error_message,\n                raw_request_json, raw_response_json, created_at, finished_at\n         from paper_ai_reading_turns where session_id = ?1 order by ordinal";
const SQL_MAPPING = "select conversation_id, expected_event_count, status from agent_paper_reading_history_migrations where paper_id=?1 and legacy_session_id=?2";
const SQL_INSERT_CONVERSATION = "insert into agent_conversations(id,title) values(?1,'新对话')";
const SQL_INSERT_BINDING = "insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id)\n         values(?1,'paper',?2)";
const SQL_INSERT_MAPPING = "insert into agent_paper_reading_history_migrations(\n            paper_id,legacy_session_id,conversation_id,expected_event_count,status)\n         values(?1,?2,?3,?4,'pending')";
const SQL_REQUIRE_EVENT_INTENT = "update agent_paper_reading_history_migrations set event_intent_required=1 where conversation_id=?1 and paper_id=?2 and legacy_session_id=?3 and status='pending'";
const SQL_RELEASE_MAPPING = "delete from agent_paper_reading_history_migrations\n         where paper_id=?1 and legacy_session_id=?2 and conversation_id=?3 and status='pending'\n           and exists(select 1 from agent_conversations where id=?3 and durable_count=0)";
const SQL_RELEASE_BINDING = "delete from agent_conversation_bindings\n             where conversation_id=?1 and resource_kind='paper' and resource_id=?2";
const SQL_RELEASE_CONVERSATION = "delete from agent_conversations\n             where id=?1 and durable_count=0\n               and not exists(select 1 from agent_conversation_bindings where conversation_id=?1)";
const SQL_MARK_COMPLETE = "update agent_paper_reading_history_migrations\n         set status='complete', completed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')\n         where paper_id=?1 and legacy_session_id=?2 and conversation_id=?3\n           and expected_event_count=?4 and status='pending'\n           and exists(select 1 from agent_conversations\n                      where id=?3 and durable_count=?4)";
const SQL_READ_JOURNAL = "select ordinal, schema_version, payload_json from agent_items\n             where conversation_id=?1 order by ordinal";

// Same Core bindings used by the original in-module regression tests.
export {persistLegacyMetadata, turnPayloads};
