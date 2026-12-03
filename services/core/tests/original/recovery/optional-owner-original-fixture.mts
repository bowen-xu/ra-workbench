import type {NoteTraceBinding} from '../../../src/runtime-plugins/literature-trace/binding.mts';
import {fromJson} from '../serde-value.mts';
import {sqlInteger} from '../sqlite-values.mts';
import {NoteDocumentSerde} from '../../../src/notes/model.mts';
import {appStoreSourcesDefault} from '../../../src/storage/source-defaults.mts';
import {object as requireJsonObject} from "../serde-value.mts";
import {allArrays as readArrayRows} from '../../../src/storage/positional-sql.mts';
/** Original ai_candidate_recovery_tests/optional_owner{,/fixture}.rs complete helpers. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID, createHash} from 'node:crypto';
import {ConversationId} from '@research-assistant/agent-core/conversation';
import {AgentEvent, type EventPayload} from '@research-assistant/agent-core/protocol';
import {Database} from '../../../src/data-interface/database.mts';
import {JournalCommand} from '../../../src/data-interface/journal.mts';
import {AgentSessionService} from '../../../src/agent/service.mts';
import {readTurnOutcome} from '../../../src/agent/repository/projection.mts';
import {AppStore} from '../../../src/storage/app-store.mts';
import {AppStorePorts, type AppStoreSources} from '../../../src/storage/ports.mts';
import type {Connection} from '../../../src/storage/connection.mts';
import {migrate} from '../../../src/storage/testing-migrations.mts';
import {RuntimeEvents} from '../../../src/runtime-events.mts';
import {RuntimePluginCatalog} from '../../../src/runtime-plugins/index.mts';
import {selectNativePackage} from '../../../src/app/runtime-plugins.mts';
import {NativeProfile} from '../../../src/runtime-plugins/native/profile.mts';
import {LiteratureTraceService} from '../../../src/runtime-plugins/literature-trace/service.mts';
import {openNoteProjectionRuntime, type NodeNoteProjectionRuntime} from '../../../src/notes/catalog/node-runtime.mts';
import * as notes from '../../../src/notes/hbs.mts';
import {commit} from '../../../src/hbs-storage.mts';
import {openDatabase} from '../notes/document-save-fixture.mts';
import {object} from '../platform/service-original-fixture.mts';
import {SQL} from './optional-owner-original-sql.mts';
export {AppStore, AppStorePorts, AgentSessionService, RuntimeEvents, RuntimePluginCatalog, LiteratureTraceService, readTurnOutcome};
export type {AppStoreSources};
const ownedProjectionRuntimes = new WeakMap<AppStore, NodeNoteProjectionRuntime>();
export async function tuple(db: Connection, sql: string, parameters: readonly unknown[] = []): Promise<unknown[]> {const statement = await db.prepare(sql); try {const rows = (await readArrayRows(statement, parameters)); assert.equal(rows.length, 1); return rows[0]!.map(value => {if (typeof value !== 'number') return value; assert.ok(Number.isSafeInteger(value), 'original i64/u64 row observation'); return BigInt(value);});} finally {await statement.finalize();}}
export async function withDb<T>(store: AppStore, operation: (db: Connection) => Promise<T>): Promise<T> {const guard = await store.connection(); try {return await operation(guard.raw);} finally {await guard.close();}}
export function paths(directory: string) {return {dataDirectory: directory, agentConfigurationDirectory: path.join(directory, 'configuration')};}
export async function open(directory: string, sources: Partial<AppStoreSources>): Promise<AppStore> {
  const provided = sources.noteProjectionRuntime;
  if (provided !== undefined) return AppStore.openWithPaths(paths(directory), AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...appStoreSourcesDefault(),...sources}));
  const runtime = await openNoteProjectionRuntime();
  try {
    const store = await AppStore.openWithPaths(paths(directory), AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...appStoreSourcesDefault(),...sources,noteProjectionRuntime:runtime}));
    ownedProjectionRuntimes.set(store, runtime);
    return store;
  } catch (cause) {
    runtime.close();
    throw cause;
  }
}
export function state(store: AppStore, run: string): Promise<unknown[]> {return withDb(store, db => tuple(db, SQL.owner[0], [run]));}
export async function assertRetained(store: AppStore, conversation: ConversationId, turn: string, recovered: boolean): Promise<void> {
  await withDb(store, async db => {
    assert.equal(await readTurnOutcome(db, conversation, turn), 'completed'); assert.deepEqual(await tuple(db, SQL.owner[1]), [2n]);
    assert.deepEqual(await tuple(db, SQL.owner[2]), [1n, 1n, recovered ? 1n : 0n, 0n]); assert.deepEqual(await tuple(db, SQL.owner[3]), [recovered ? 'overview_ready' : 'overview_running']);
  });
}
export async function saveCoreNote(store: AppStore, page: string, operation: string) {
  return withDb(store, async db => {
    const document = fromJson(NoteDocumentSerde,{schemaVersion: 1n, pageId: page, blocks: [{id: 'optional-owner-note', type: 'paragraph', props: {}, content: {kind: 'inline', items: [{type: 'text', text: 'initial', styles: []}]}, children: []}]});
    const initial = object(await notes.seed(db, page, document)), saved = structuredClone(initial.saved!), blocks = object(saved).blocks; assert.ok(Array.isArray(blocks));
    const items = object(object(blocks[0]!).content!).items; assert.ok(Array.isArray(items)); object(items[0]!).text = 'Core note remains available';
    const result = object(await commit(store.generationPolicySource(), store.paperReadingSource(), db, 'note', page, {id: operation, expectedVersion: sqlInteger(initial.version), saved, baseline: initial.baseline!})), snapshot = object(result.snapshot!);
    assert.deepEqual(snapshot.saved, saved); assert.deepEqual(snapshot.baseline, initial.baseline); return structuredClone(snapshot);
  });
}
export async function close(store: AppStore, service: AgentSessionService): Promise<void> {
  await service.shutdown(); await store.sharedAgentConnection().close();
  const runtime = ownedProjectionRuntimes.get(store); ownedProjectionRuntimes.delete(store); runtime?.close();
}
export async function closeNative(service: LiteratureTraceService): Promise<void> {await service.shutdown(); await service.catalog[Symbol.asyncDispose]();}
export async function insertStrandedOverviewForRun(db: Connection, errorCode: string, run: string): Promise<void> {
  const payload = '{"kind":"paper_overview_unit_v1","schemaVersion":1}', hash = createHash('sha256').update(payload).digest('hex');
  await db.exec(SQL.fixture[0]); await db.run(SQL.fixture[1], ['b'.repeat(64), errorCode, run]); await db.run(SQL.fixture[2], [errorCode, run]);
  await db.run(SQL.fixture[3], ['b'.repeat(64), run]); await db.run(SQL.fixture[4], [hash, run]); await db.run(SQL.fixture[5], [payload, hash, run]);
  await db.run(SQL.fixture[6], []); await db.exec(SQL.fixture[7]); await db.run(SQL.fixture[8], [errorCode]);
}
export async function pendingCompletion(directory: string, originalCause: boolean): Promise<[string, ConversationId, string]> {
  const run = randomUUID(), conversation = ConversationId.fromUuid(randomUUID()), request = randomUUID(), turn = randomUUID(), filename = path.join(directory, 'research-assistant.sqlite3');
  const sql = await openDatabase(filename); await migrate(sql); await insertStrandedOverviewForRun(sql, 'storage_error', run);
  await sql.run(SQL.fixture[9], [run, originalCause ? 1n : 0n]); await sql.exec(SQL.fixture[10]); if (!originalCause) await sql.exec(SQL.fixture[11]);
  await sql.run(SQL.fixture[12], [conversation]); await sql.run(SQL.fixture[13], [conversation, request, turn, randomUUID()]); await sql.run(SQL.fixture[14], [run, conversation, request]);
  const database = await Database.open(sql, path.join(directory, 'data-log.sqlite')), event = (sequence: bigint, payload: EventPayload) => AgentEvent.new(conversation, sequence, sequence, request, payload);
  for (const [expected, events, mode] of [
    [0n, [event(1n, {type: 'turnStarted', taskKind: 'regular', turnId: turn, contextSnapshotId: randomUUID(), model: {providerId: 'fixture-generation', modelId: 'fixture-v1', revision: null}}), event(2n, {type: 'phaseChanged', turnId: turn, phase: 'runningModel'})], 'immediate'],
    [2n, [event(3n, {type: 'turnFinished', turnId: turn, outcome: 'completed'})], 'automatic'],
  ] as const) await database.write(JournalCommand.new(conversation, randomUUID(), expected, events, null, 1_790_000_000_000n), {mode});
  // Original Drop leaves the accepted suffix unmaterialized. This is the same owner's physical close gate;
  // never replace it with shutdown/materialize or a fixture that fabricates a journal checkpoint.
  assert.ok(database.owner); await database.owner.close(false); await database.raw.run(connection => connection.close());
  const observer = await openDatabase(filename); try {assert.deepEqual(await tuple(observer, SQL.fixture[15]), [1n]); assert.equal(await readTurnOutcome(observer, conversation, turn), null);} finally {await observer.close();}
  return [run, conversation, turn];
}
export async function nativeSources(): Promise<[AppStoreSources & {nativeNoteTrace:NoteTraceBinding}, LiteratureTraceService]> {
  const explicit = process.env.RESEARCH_ASSISTANT_CONTEXT_METADATA_PACKAGE_ROOT, selectedKey = explicit === undefined ? null : process.env.RESEARCH_ASSISTANT_CONTEXT_METADATA_PACKAGE_KEY;
  if (explicit !== undefined) assert.ok(selectedKey, 'exact native package key');
  const independent = process.env.RESEARCH_ASSISTANT_TEST_LITERATURE_PACKAGE; if (explicit === undefined) assert.ok(independent, 'explicit independent literature package');
  const originalRoot = explicit ?? path.dirname(independent!), repository = fileURLToPath(new URL('../../../../../', import.meta.url));
  assert.equal((await fs.lstat(originalRoot)).isDirectory(), true); const root = await fs.realpath(originalRoot), temporary = path.join(repository, '.tmp'); assert.ok(root.startsWith(temporary + path.sep) && root !== temporary);
  const catalog = new RuntimePluginCatalog(root).withNativeWritingPreview(true), listing = await catalog.discover(), expectedKey = selectedKey ?? selectNativePackage(listing.packages, NativeProfile.SourceTrace), package_ = listing.packages.find(item => item.packageKey === expectedKey);
  assert.ok(package_, 'exact independent literature package'); assert.equal(selectNativePackage([package_], NativeProfile.SourceTrace), package_.packageKey); const key = package_.packageKey, entry = object(requireJsonObject(package_.manifest).native).entry; assert.equal(typeof entry, 'string');
  const resource = await catalog.resource(key, entry as string), header = Buffer.from(resource.bytes).subarray(0, 19).toString();
  assert.ok(header === '#!/usr/bin/env node' || !header.startsWith('#!'), 'compiled Node production host required');
  const service = new LiteratureTraceService(catalog); return [{...appStoreSourcesDefault(),nativeNoteTrace: {service, packageKey: key}}, service];
}
