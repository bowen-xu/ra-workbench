// Original storage_startup_terminal_queue_tests.rs Fixture. No current-schema reset.
import assert from 'node:assert/strict';
import path from 'node:path';
import {AgentEvent, ConversationProjection} from '@research-assistant/agent-core/protocol';
import type {EventPayload, TurnOutcome} from '@research-assistant/agent-core/protocol';
import {HistoryQuery} from '@research-assistant/agent-core/conversation';
import type {SubmissionInput, SubmissionRecord} from '@research-assistant/agent-core/submission';
import {SqliteLog} from '@research-assistant/data-runtime/sqlite';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {JournalCommand} from '../../services/core/src/data-interface/journal.mts';
import {journalOperationId} from '../../services/core/src/data-interface/operation-identity.mts';
import {createConversation, readHistory} from '../../services/core/src/agent/repository/journal.mts';
import * as inputQueue from '../../services/core/src/agent/repository/input-queue.mts';
import {backfillMigrationChecksums} from '../../services/core/src/storage/integrity.mts';
import {AppStore} from '../../services/core/src/storage/app-store.mts';
import {AppStorePorts} from '../../services/core/src/storage/ports.mts';
import {RuntimeEvents} from '../../services/core/src/runtime-events.mts';
import {source as workspaceResourceSource} from '../../services/core/tests/original/workspace-resources/test-sources.mts';
import {source as contextCatalogSource} from '../../services/core/src/app/context-catalog.mts';
import {openNoteProjectionRuntime} from '../../services/core/src/notes/catalog/node-runtime.mts';
import {registerProjectionFunctions} from '../../services/core/src/notes/projection-functions.mts';
import {readText, type SqlRow} from '../../services/core/src/notes/sql-values.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
import {open, migrateThrough, latest, latestRegistered, checksums, jsonParse, jsonField, scalar, integer, sql, SQL, randomUUID} from './data-migration-original-terminal-upgrades-fixture.mts';
import type {Connection, JsonValue, JsonObject} from './data-migration-original-terminal-upgrades-fixture.mts';
export async function queue(db: Connection, conversation: string): Promise<JsonValue> {const value = await scalar(db, sql('startup:queue', 0), [conversation]); assert.equal(typeof value, 'string'); return jsonParse(value as string);}
export async function preserved(db: Connection): Promise<string[]> {const queries = SQL['startup:preserved']; assert.ok(queries); const result: string[] = []; for (const statement of queries) for (const row of await db.all(statement, [])) {const value = Object.values(row)[0]; assert.equal(typeof value, 'string'); result.push(value as string);} return result;}
export async function closeStore(store: AppStore): Promise<void> {const db = store.sharedAgentConnection(); await db.shutdown(); assert.ok(db.owner); await db.owner.close(false); await db.raw.run(async sql => {if (sql.open) await sql.close();}); storeRuntimes.get(store)?.close(); storeRuntimes.delete(store);}
export class TerminalStartupFixture {
  constructor(readonly file: string, readonly record: SubmissionRecord, readonly events: readonly AgentEvent[], readonly queue: JsonValue,
    readonly preserved: readonly string[], readonly checksums: readonly unknown[], readonly epoch: string, readonly terminalBatch: string, readonly version: number) {}
  get root(): string {return path.dirname(this.file);}
  get logPath(): string {return path.join(this.root, 'data-log.sqlite');}
  sql(): Promise<Connection> {return open(this.file);}
  async withSql<Value>(operation: (db: Connection) => Promise<Value>): Promise<Value> {const db = await this.sql(), projection = await openNoteProjectionRuntime(); registerProjectionFunctions(db, projection); try {return await operation(db);} finally {projection.close(); await db.close();}}
  async factory(): Promise<AppStore> {
    const events = new RuntimeEvents((_name, _payload) => {}), projection = await openNoteProjectionRuntime();
    try {
      const store = await AppStore.openWithPaths({dataDirectory: this.root, agentConfigurationDirectory: path.join(this.root, 'configuration')},
        AppStorePorts.withEvents(events, {workspaceResourceSource: workspaceResourceSource(), contextCatalogSource: contextCatalogSource(), noteProjectionRuntime: projection}));
      storeRuntimes.set(store, projection); return store;
    } catch (cause) {projection.close(); throw cause;}
  }
  async assertPending(): Promise<void> {
    await this.withSql(async db => {
      assert.equal(await integer(db, sql('startup:assert_pending', 0)), 1n); assert.equal(await integer(db, sql('startup:assert_pending', 1), [this.record.conversation_id]), BigInt(this.events.length - 1));
      assert.deepEqual(await queue(db, this.record.conversation_id), this.queue); assert.deepEqual(await preserved(db), this.preserved); assert.deepEqual(await checksums(db, this.version), this.checksums);
    });
    const log = await SqliteLog.open(this.logPath, {epoch: this.epoch}); try {const head = await log.head(); assert.equal(head.position, 2n); assert.equal(head.synced, 2n);} finally {await log.close();}
  }
  async assertRecovered(db: Connection): Promise<void> {
    assert.equal(await latest(db), latestRegistered()); assert.deepEqual(await checksums(db, this.version), this.checksums); assert.deepEqual(await preserved(db), this.preserved); assert.equal(await integer(db, sql('startup:assert_recovered', 0)), 2n);
    const expected = structuredClone(this.queue) as JsonObject, revision = jsonField(this.queue, 'revision'); assert.ok(typeof revision === 'bigint'); expected.revision = revision + 1n; expected.paused = true; assert.deepEqual(await queue(db, this.record.conversation_id), expected);
    const history = await readHistory<AgentEvent>(db, HistoryQuery.new(this.record.conversation_id, 0n, 100)); assert.deepEqual(history.items.map(event => event.toWire()), this.events.map(event => event.toWire()));
    const operation = journalOperationId(this.record.conversation_id, this.terminalBatch), receipt = await db.get(sql('startup:assert_recovered', 1), [operation]) as SqlRow; assert.ok(receipt);
    assert.deepEqual([readText(receipt, 'epoch'), BigInt(receipt.position as number | bigint), readText(receipt, 'result_json')], [this.epoch, 2n, String(this.events.length)]); assert.equal(await integer(db, sql('startup:assert_recovered', 2)), 1n);
  }
  static async create(version: number, snapshotVersion: number, outcome: TurnOutcome): Promise<TerminalStartupFixture> {
    const file = await upgradeFilename('research-assistant.sqlite3'), sql = await open(file), projectionRuntime = await openNoteProjectionRuntime(); await migrateThrough(sql, version, projectionRuntime); await backfillMigrationChecksums(sql); const originalChecksums = await checksums(sql, version), conversation = randomUUID(); await createConversation(sql, conversation, 'Before');
    const database = await Database.open(sql, path.join(path.dirname(file), 'data-log.sqlite'));
    const renamed = await database.renameConversation({operation_id: randomUUID(), id: conversation, expected_title: 'Before', title: 'After'}); assert.equal(renamed.sqlFence.position, 0n);
    const inputId = randomUUID(), input: SubmissionInput = {remoteCompactionV2: null, text: 'queued text', userInput: [{type: 'text', text: 'queued text', textElements: []}], skillInstructions: [], instructions: [], instructionConfigs: [], skills: [], model: {providerId: 'fixture', modelId: 'fixture', revision: null}, reasoningEffort: null, serviceTier: null, context: []};
    const prepared = await database.withGuard(async guard => {
      let q = await inputQueue.applyChecked(guard.raw, conversation, randomUUID(), 0n, {kind: 'add', input: {id: inputId, text: input.text, userInput: input.userInput, origin: {kind: 'manuscript', resourceId: randomUUID()}}}, async () => {});
      if (snapshotVersion === 4) {const tail = randomUUID(); q = await inputQueue.applyChecked(guard.raw, conversation, randomUUID(), q.revision(), {kind: 'add', input: {id: tail, text: 'held tail', userInput: [], origin: null}}, async () => {}); q = await inputQueue.applyChecked(guard.raw, conversation, randomUUID(), q.revision(), {kind: 'pauseInput', id: tail}, async () => {});}
      const [record] = await inputQueue.preparePreviewChecked(guard.raw, conversation, randomUUID(), q.revision(), inputId, input, async () => {}), frozen = await queue(guard.raw, conversation); assert.equal(jsonField(frozen, 'version'), BigInt(snapshotVersion)); return {record, frozen, saved: await preserved(guard.raw)};
    });
    const {record, frozen, saved} = prepared, event = (seq: bigint, payload: EventPayload) => AgentEvent.new(conversation, seq, seq, record.request_id, payload);
    const events = [event(1n, {type: 'turnStarted', taskKind: 'regular', turnId: record.turn_id, contextSnapshotId: record.context_snapshot_id, model: record.input.model})]; if (outcome === 'failed') events.push(event(2n, {type: 'turnFailed', turnId: record.turn_id, error: 'Synthetic accepted failure', category: 'provider'}));
    await database.write(JournalCommand.new(conversation, randomUUID(), 0n, events, null, 1790000000000n), {mode: 'immediate'});
    const epoch = await database.withGuard(guard => scalar(guard.raw, sqlLiteralEpoch)); assert.equal(typeof epoch, 'string'); const terminal = event(BigInt(events.length + 1), {type: 'turnFinished', turnId: record.turn_id, outcome}), terminalBatch = randomUUID();
    await database.write(JournalCommand.new(conversation, terminalBatch, BigInt(events.length), [terminal], null, 1790000000001n), {mode: 'automatic', durability: 'device'}); events.push(terminal);
    const projection = ConversationProjection.new(conversation); for (const item of events) projection.apply(item); assert.equal(projection.turn(record.turn_id)?.outcome, outcome);
    if (version < 215) {await assert.rejects(database.materialize()); await assert.rejects(database.materialize());}
    assert.ok(database.owner); await database.owner.close(false); projectionRuntime.close(); await sql.close(); const fixture = new TerminalStartupFixture(file, record, events, frozen, saved, originalChecksums, epoch as string, terminalBatch, version); await fixture.assertPending(); return fixture;
  }
}
// Original fixture() query, kept distinct from the SQL connection variable.
const sqlLiteralEpoch = sql('startup:fixture', 0);
const storeRuntimes = new WeakMap<object, {close(): void}>();
