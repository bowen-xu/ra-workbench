import {observeSql} from '../../storage/sql-authorizer.mts';
// Complete original duplicate_undo_check.rs: actual host undo, late faults and cold checks.
import fs from 'node:fs/promises'; import path from 'node:path';
import type {AppStore} from '../../storage/index.mts'; import type {LiteratureTraceService} from '../../runtime-plugins/literature-trace/service.mts';
import {MergeSnapshotSerde} from '@research-assistant/workbench-backend-sdk/duplicate-merge';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {field, text, integer, has, equal, jsonText, nativeFailure} from './duplicate-merge-check/values.mts';
import * as fixture from './duplicate-undo-check/fixture.mts'; import * as readback from './duplicate-undo-check/readback.mts';
const CONFLICT = '合并后的分类已修改，请先恢复分类到合并后的状态再撤销合并';
interface ExpectedFailure {code: string; outcome: string; phase: string;}
async function rejected(store: AppStore, service: LiteratureTraceService, key: string, note: JsonValue, operation: string, expected: ExpectedFailure): Promise<JsonValue> {
  const before = await readback.snapshot(store), error = await nativeFailure(service.undoMergeOperation(store.sharedAgentConnection(), key, operation), 'synthetic undo failure unexpectedly succeeded');
  await readback.assertNote(store, note); const after = await readback.snapshot(store), value = error.toJSON();
  if (error.code !== expected.code || error.pluginId !== 'literature_library' || error.packageKey !== key || field(value, 'operationId') !== operation || error.instanceId === null || field(value, 'duplicateUndo', 'outcome') !== expected.outcome || field(value, 'duplicateUndo', 'problem', 'phase') !== expected.phase || has(field(value, 'duplicateUndo'), 'rollbackError') || !equal(before, after)) throw new Error(`undo failure lost identity/outcome/phase or did not preserve its fixed snapshot: ${jsonText(value)}`);
  if (expected.outcome === 'rolledBack' && error.requestId === null) throw new Error('dispatched undo failure lost its native request identity');
  if (expected.code === 'invalid_input' && error.message !== CONFLICT) throw new Error('undo after-conflict original message changed');
  if (expected.code === 'connector_error' && !error.message.startsWith('DOI 元数据请求失败：')) throw new Error('original stored-snapshot codec error prefix changed');
  if (jsonText(value).includes('private synthetic undo fault')) throw new Error('undo SQL diagnostic exposed raw trigger text');
  return {operationId: operation, error: value, fixedSnapshotUnchanged: true};
}
async function conflictFixture(store: AppStore, label: string): Promise<fixture.Case> {
  const c = await fixture.seed(store, label, 'Full'), classification = c.snapshot.classification; if (classification === null) throw new Error('classification missing');
  c.snapshot = {...c.snapshot, classification: {...classification, afterMemberships: classification.afterMemberships.slice(0, -1)}};
  await fixture.changeSnapshot(store, c, Buffer.from(MergeSnapshotSerde.encode(c.snapshot)).toString('utf8')); return c;
}
async function lateFailures(store: AppStore, service: LiteratureTraceService, key: string, note: JsonValue): Promise<JsonValue[]> {
  let c = await fixture.seed(store, 'late-mark', 'Full'), guard = await store.connection();
  try {await guard.raw.exec("create temp trigger synthetic_undo_mark_fail before update of state on merge_operations\n         when old.id='undo-late-mark' and new.state='undone' begin\n           select raise(abort,'private synthetic undo fault'); end;");} finally {await guard.close();}
  let mark: JsonValue | undefined, failure: unknown;
  try {mark = await rejected(store, service, key, note, c.id, {code: 'storage_error', outcome: 'rolledBack', phase: 'restore'});} catch (cause) {failure = cause;}
  guard = await store.connection(); try {await guard.raw.exec('drop trigger synthetic_undo_mark_fail');} finally {await guard.close();} if (failure !== undefined) throw failure; if (mark === undefined) throw new Error('late mark failure missing');
  if (integer(field(mark, 'error', 'duplicateUndo', 'problem', 'cause', 'diagnostic', 'sqliteExtendedCode')) !== 1811n) throw new Error('late markUndone failure lost its safe SQLite 1811 cause');
  c = await fixture.seed(store, 'late-search', 'Full'); const attempts = new BigUint64Array(new SharedArrayBuffer(8));
  guard = await store.connection(); try {
    // Original counted authorizer callback; declarative SQLite policy alone cannot supply its observed count.
    await observeSql(guard.raw,[{action:18,argument1:'literature_search',decision:'deny',count:{buffer:attempts.buffer,index:0}}]);
  } finally {await guard.close();}
  let search: JsonValue | undefined; failure = undefined;
  try {search = await rejected(store, service, key, note, c.id, {code: 'storage_error', outcome: 'rolledBack', phase: 'search'});} catch (cause) {failure = cause;}
  guard = await store.connection(); try {await observeSql(guard.raw,null);} finally {await guard.close();} if (failure !== undefined) throw failure; if (search === undefined) throw new Error('late search failure missing');
  if (Atomics.load(attempts,0) === 0n || integer(field(search, 'error', 'duplicateUndo', 'problem', 'cause', 'diagnostic', 'sqliteExtendedCode')) !== 23n) throw new Error('actual late FTS write was not rejected with safe SQLite AUTH cause');
  return [mark, {failure: search, ftsInsertAttempts: Atomics.load(attempts,0)}];
}
export async function run(store: AppStore, service: LiteratureTraceService, key: string): Promise<JsonValue> {
  const note = await fixture.seedNote(store), successes: JsonValue[] = [];
  for (const [label, mode] of [['full', 'Full'], ['none', 'NoClassification'], ['nal-none', 'NoNal']] as const) {const c = await fixture.seed(store, label, mode), before = await readback.snapshot(store); await service.undoMergeOperation(store.sharedAgentConnection(), key, c.id); await readback.assertNote(store, note); const after = await readback.assertSuccess(store, c, before); successes.push({operationId: c.id, mode: label, snapshotBefore: before, snapshotAfter: after});}
  const duplicate = await rejected(store, service, key, note, 'undo-full', {code: 'not_found', outcome: 'notStarted', phase: 'header'}), missing = await rejected(store, service, key, note, 'undo-missing', {code: 'not_found', outcome: 'notStarted', phase: 'header'});
  const c = await fixture.seed(store, 'bad-snapshot', 'Full'); await fixture.changeSnapshot(store, c, '{"createdReadingState":"wrong"}');
  const invalid = await rejected(store, service, key, note, c.id, {code: 'connector_error', outcome: 'notStarted', phase: 'snapshot'}), late = await lateFailures(store, service, key, note), conflict = await conflictFixture(store, 'conflict');
  const rejectedConflict = await rejected(store, service, key, note, conflict.id, {code: 'invalid_input', outcome: 'rolledBack', phase: 'classificationCheck'}); await readback.assertNote(store, note);
  return {noteId: fixture.NOTE, noteDocument: note, successes, duplicateAppliedFailure: duplicate, missingFailure: missing, snapshotFailure: invalid, lateRollbackFailures: late, conflictFailure: rejectedConflict, coldConflictOperation: conflict.id, sqlSnapshot: await readback.snapshot(store), optionalBranchesPreserved: true, noncanonicalStoredFactDecoded: true, coreNoteDerivedProjectionsIncluded: true, lateWritesRolledBack: true, successfulCallsExposeRequestIdentity: false, snapshotScope: '29 fixed projections of synthetic undo rows, two state revisions, literature FTS and one Core note/document/catalog/metadata/search; not whole-database or file bytes', coreOnly: true};
}
export async function reopen(store: AppStore, service: LiteratureTraceService, key: string, directory: string): Promise<JsonValue> {
  const originalPath = path.join(directory, 'receipt.json'), originalBytes = await fs.readFile(originalPath), original = decodeJsonValue(originalBytes);
  if (field(original, 'status') !== 'passed-duplicate-undo-native-core-only' || field(original, 'packageKey') !== key || field(original, 'shutdown') !== 'passed' || field(original, 'coreOnly') !== true || field(original, 'noteId') !== fixture.NOTE || field(original, 'optionalBranchesPreserved') !== true || field(original, 'lateWritesRolledBack') !== true) throw new Error('cold undo requires the original successfully settled synthetic receipt');
  const note = field(original, 'noteDocument'); await readback.assertNote(store, note); const before = await readback.snapshot(store); if (!equal(before, field(original, 'sqlSnapshot'))) throw new Error('SQL/log cold reopen changed the fixed undo/Core note projections');
  const operation = text(field(original, 'coldConflictOperation')), failure = await rejected(store, service, key, note, operation, {code: 'invalid_input', outcome: 'rolledBack', phase: 'classificationCheck'});
  if (!equal(await readback.snapshot(store), before) || !(await fs.readFile(originalPath)).equals(originalBytes)) throw new Error('cold undo changed data or overwrote the original successful receipt');
  return {noteId: fixture.NOTE, noteDocument: note, sqlSnapshot: before, coldConflictFailure: failure, originalReceiptUnchanged: true, coldSqlLogReopen: true, seedOrCommittedUndoReplay: false, optionalBranchesPreserved: true, lateWritesRolledBack: true, coreOnly: true};
}
