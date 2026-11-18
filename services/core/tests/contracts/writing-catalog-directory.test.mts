import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {InputSerde, DecisionSerde, type Input, type Decision} from '@research-assistant/workbench-backend-sdk/writing-project';
import {CatalogInputSerde, CatalogDecisionSerde, type CatalogInput, type CatalogDecision, type ItemInput, type ItemPreparation, type ItemPlan} from '@research-assistant/workbench-backend-sdk/writing-catalog';
import {DirectoryInputSerde, DirectoryDecisionSerde, type DirectoryInput, type DirectoryStage, type DirectoryRejection} from '@research-assistant/workbench-backend-sdk/writing-directory';
import type {DataRows} from '@research-assistant/workbench-backend-sdk/data';
import type {NoteDocument} from '@research-assistant/workbench-backend-sdk/note-document';
import type {Connection} from '../../src/storage/connection.mts';
import {Operation, Origin} from '../../src/runtime-plugins/writing-projects/files/catalog-preparation.mts';
import {DirectoryRuntime, value} from '../../src/runtime-plugins/writing-projects/files/directories.mts';
import {notesProblem, queryCatalog} from '../../src/runtime-plugins/writing-projects/files/catalog-query.mts';
import {writeFile} from '../../src/runtime-plugins/writing-projects/files/save.mts';
import {FileOperation} from '../../src/runtime-plugins/writing-projects/files.mts';
import {TextFileError, textFileError} from '../../src/scoped-text-files.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NotesCommandError} from '../../src/notes/error.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {registerProjectionFunctions} from '../../src/notes/projection-functions.mts';

const key = 'synthetic-package', revision = 9007199254740993n;
const file = {manuscriptId: 'manuscript', path: 'notes/note.ranote', hash: 'a'.repeat(64)};
const rows: DataRows = {rows: [[{kind: 'text', value: file.manuscriptId}, {kind: 'text', value: file.path}, {kind: 'text', value: file.hash}]]};
const input: ItemInput = {file, noteTitle: 'note', read: {kind: 'read', content: 'synthetic source', hash: file.hash}};
const document: NoteDocument = {schemaVersion: 1n, pageId: 'note', title: null,
  blocks: [{id: 'block', type: 'paragraph', props: {}, children: [], content: {kind: 'inline', items: [{type: 'text', text: 'Ａlpha Ä 🧪', styles: []}]}}]};

function native(decision: Decision, request: Input, index = 0) {
  return {instanceId: `instance-${index}`, requestId: `request-${index}`,
    output: {input: InputSerde.decode(InputSerde.encode(request)), decision: DecisionSerde.decode(DecisionSerde.encode(decision))}};
}

function catalog(replies: readonly CatalogDecision[]) {
  const queue = [...replies], seen: CatalogInput[] = [];
  const host = {key, mismatch: Operation.prototype.mismatch, decide: Operation.prototype.decide,
    pending: Operation.prototype.pending, item: Operation.prototype.item,
    service: {async projectDecision(packageKey: string, request: Input) {
      assert.equal(packageKey, key); assert.equal(request.kind, 'catalogPreparation');
      if (request.kind !== 'catalogPreparation') throw new Error('wrong outer request');
      seen.push(CatalogInputSerde.decode(CatalogInputSerde.encode(request.input)));
      const reply = queue.shift(); if (!reply) throw new Error('synthetic decision queue exhausted');
      return native({kind: 'catalogPreparation', decision: CatalogDecisionSerde.decode(CatalogDecisionSerde.encode(reply))}, request, seen.length - 1);
    }}};
  return {host, seen};
}

async function noteStore(t: TestContext) {
  const runtime = await openNoteProjectionRuntime(), db = await sqlite3.open(':memory:');
  db.configure('integerMode', 'bigint');
  registerProjectionFunctions(db, runtime);
  t.after(async () => {await db.close(); runtime.close();});
  let active = 0;
  const store = {
    async connection() {active++; return {raw: db, requireRecovery() {throw new Error('unexpected fixture recovery');}, async [Symbol.asyncDispose]() {active--;}};},
    async query<T>(query: (connection: Connection) => Promise<T>): Promise<T> {active++; try {return await query(db);} finally {active--;}}
  };
  return {runtime, db, store, active: () => active};
}

test('directory stages preserve ready values, every original rejection category and unavailable failure', () => {
  assert.equal(value({state: 'ready', value: null}, key), null);
  const payload = {revision}; assert.equal(value({state: 'ready', value: payload}, key), payload);
  const rejected: readonly (readonly [DirectoryRejection, string, string])[] = [
    [{kind: 'domain', reason: 'invalidPath'}, 'invalid_input', '稿件路径无效'],
    [{kind: 'storedJson', message: 'stored-json-detail'}, 'storage_error', 'stored-json-detail'],
    [{kind: 'inputInvalid', message: 'input-detail'}, 'plugin_host_input_invalid', 'input-detail'],
  ];
  for (const [reason, code, message] of rejected) assert.throws(() => value({state: 'rejected', reason}, key),
    cause => cause instanceof NativeHostError && cause.code === code && cause.message === message && cause.packageKey === key);
  assert.throws(() => value({state: 'unavailable'} satisfies DirectoryStage<null>, key),
    cause => cause instanceof NativeHostError && cause.code === 'plugin_host_response_mismatch');
});

test('directory exchange keeps outer kind, inner phase, stage state and native request identity', async () => {
  const request: DirectoryInput = {phase: 'preflight', request: {kind: 'rename', manuscriptId: 'manuscript', fromPath: 'from', toPath: 'to'}, manuscript: null, files: null};
  const decision = DirectoryDecisionSerde.decode(DirectoryDecisionSerde.encode({phase: 'preflight', manuscript: {state: 'unavailable'}, files: {state: 'ready', value: null}}));
  const host = {operation: {key, async decide(outer: Input) {
    assert.equal(outer.kind, 'directory'); if (outer.kind !== 'directory') throw new Error('wrong outer request');
    assert.deepEqual(DirectoryInputSerde.decode(DirectoryInputSerde.encode(outer.input)), request);
    return native({kind: 'directory', decision}, outer);
  }}};
  const result: unknown = await Reflect.apply(DirectoryRuntime.prototype.decide, host, [request]);
  assert.ok(Array.isArray(result)); assert.deepEqual(result[0], decision);
  assert.deepEqual({...result[1]}, {instanceId: 'instance-0', requestId: 'request-0'});
});

test('catalog pending preserves exact row order, path and hash through actual production methods', async () => {
  const {host, seen} = catalog([{phase: 'pending', files: [file]}]);
  const result: unknown = await Reflect.apply(Operation.prototype.pending, host, [rows]);
  assert.deepEqual(result, [file]); assert.deepEqual(seen, [{phase: 'pending', rows}]);
  const forged = catalog([{phase: 'pending', files: [{...file, hash: 'different'}]}]);
  await assert.rejects(Reflect.apply(Operation.prototype.pending, forged.host, [rows]),
    cause => cause instanceof NativeHostError && cause.code === 'plugin_host_response_mismatch' && cause.instanceId === 'instance-0' && cause.requestId === 'request-0');
});

test('catalog item keeps preparation identity and returns the final decision origin', async () => {
  const preparation: ItemPreparation = {input, note: null}, plan: ItemPlan = {preparation, effect: {kind: 'error', cause: 'synthetic'}, duplicateIdentityCause: 'duplicate'};
  const {host, seen} = catalog([{phase: 'prepareItem', preparation}, {phase: 'finishItem', plan}]);
  const result: unknown = await Reflect.apply(Operation.prototype.item, host, [input]);
  assert.ok(Array.isArray(result)); assert.deepEqual(result[0], plan);
  assert.ok(result[1] instanceof Origin); assert.equal(result[1].requestId, 'request-1');
  assert.deepEqual(seen, [{phase: 'prepareItem', item: input}, {phase: 'finishItem', preparation, analysis: null}]);
});

test('catalog item rejects changed preparation and changed final plans with their original request identities', async () => {
  const changed: ItemPreparation = {input: {...input, file: {...file, hash: 'changed'}}, note: null};
  const wrongPreparation = catalog([{phase: 'prepareItem', preparation: changed}]);
  await assert.rejects(Reflect.apply(Operation.prototype.item, wrongPreparation.host, [input]),
    cause => cause instanceof NativeHostError && cause.requestId === 'request-0');
  const preparation: ItemPreparation = {input, note: null};
  const wrongPlan = catalog([{phase: 'prepareItem', preparation}, {phase: 'finishItem', plan: {preparation: changed, effect: {kind: 'error', cause: 'synthetic'}, duplicateIdentityCause: 'duplicate'}}]);
  await assert.rejects(Reflect.apply(Operation.prototype.item, wrongPlan.host, [input]),
    cause => cause instanceof NativeHostError && cause.code === 'plugin_host_response_mismatch' && cause.requestId === 'request-1');
});

test('catalog document analysis borrows the registered text runtime and releases database access before the next native wait', async t => {
  const f = await noteStore(t), preparation: ItemPreparation = {input, note: {kind: 'document', note: {noteId: 'note', document}}};
  const plan: ItemPlan = {preparation, effect: {kind: 'error', cause: 'synthetic'}, duplicateIdentityCause: 'duplicate'};
  const {host, seen} = catalog([{phase: 'prepareItem', preparation}, {phase: 'finishItem', plan}]);
  const original = host.service.projectDecision; host.service.projectDecision = async (packageKey, request) => {assert.equal(f.active(), 0); return original(packageKey, request);};
  await Reflect.apply(Operation.prototype.item, {...host, store: f.store}, [input]);
  const last = seen[1]; assert.equal(last?.phase, 'finishItem'); if (last?.phase !== 'finishItem') throw new Error('missing final phase');
  assert.deepEqual(last.analysis, {document, knownBlockTypes: ['paragraph'], result: {kind: 'ready', text: 'Ａlpha Ä 🧪', foldedText: f.runtime.text.fold('Ａlpha Ä 🧪')}});
});

test('file save preparation uses the same registered document analysis before applying the native result', async t => {
  const f = await noteStore(t), seen: Input[] = [];
  const request = {manuscriptId: file.manuscriptId, relativePath: file.path, content: 'synthetic', expectedSha256: null};
  const host = {key, store: f.store,
    resources: {projects: {async get() {return {rows: []};}}},
    async decide(outer: Input) {
      assert.equal(f.active(), 0); seen.push(InputSerde.decode(InputSerde.encode(outer)));
      return native(outer.kind === 'prepareFileSave' ? {kind: 'fileSavePrepared', preparation: {request, fileKind: 'note', note: {kind: 'document', note: {noteId: 'note', document}}}} : {kind: 'rejected', reason: 'invalidPath'}, outer, seen.length - 1);
    }};
  await assert.rejects(Reflect.apply(writeFile, undefined, [host, request, 'Save', {}, {value: {status: 'notStarted'}}]),
    cause => cause instanceof NativeHostError && cause.code === 'invalid_input' && cause.requestId === 'request-1');
  const last = seen[1]; assert.equal(last?.kind, 'finishFileSave'); if (last?.kind !== 'finishFileSave') throw new Error('missing finish request');
  assert.equal(last.noteAnalysis?.result.kind, 'ready'); assert.deepEqual(last.noteAnalysis?.document, document);
});

test('catalog batch and finish execute the production loop with exact counts and released database captures', async t => {
  const f = await noteStore(t);
  await f.db.exec('create table catalog_counts(pending integer,error integer); insert into catalog_counts values(0,0)');
  for (const retryErrors of [false, true]) {
    const result = {processedCount: 0n, pendingCount: 0n, errorCount: 0n};
    const {host, seen} = catalog([{phase: 'batch', statuses: ['pending', 'error']}, {phase: 'pending', files: []}, {phase: 'finish', result}]);
    const nativeDecision = host.service.projectDecision;
    host.service.projectDecision = async (packageKey, request) => {assert.equal(f.active(), 0); return nativeDecision(packageKey, request);};
    let retried = false;
    const resources = {
      async retry(connection: Connection, statuses: readonly string[]) {assert.deepEqual(statuses, ['pending', 'error']); retried = true; await connection.run('update catalog_counts set error=0');},
      async pending(_connection: Connection, statuses: readonly string[]) {assert.deepEqual(statuses, ['pending', 'error']); return {rows: []};},
      async counts(connection: Connection): Promise<DataRows> {
        const row = await connection.get('select pending,error from catalog_counts');
        if (typeof row?.pending !== 'bigint' || typeof row.error !== 'bigint') throw new Error('invalid synthetic count row');
        return {rows: [[{kind: 'integer', value: row.pending}, {kind: 'integer', value: row.error}]]};
      },
    };
    const outcome = {value: {status: 'notStarted'}};
    const actual: unknown = await Reflect.apply(Operation.prototype.run, {...host, store: f.store, resources}, [retryErrors, 'live', outcome]);
    assert.deepEqual(actual, result); assert.equal(retried, retryErrors);
    assert.deepEqual(seen.map(value => value.phase), ['batch', 'pending', 'finish']);
    assert.equal(outcome.value.status, retryErrors ? 'unknown' : 'notStarted'); assert.equal(f.active(), 0);
  }
});

test('the original file-error adapter preserves finite file codes and the original IO cause', () => {
  for (const kind of ['InvalidPath', 'FileNotFound', 'FileConflict', 'FileTooLarge', 'UnsupportedEncoding', 'SymlinkNotAllowed'] as const) {
    const cause = new TextFileError(kind), error: unknown = Reflect.apply(FileOperation.prototype.fileError, {key}, [cause]);
    assert.ok(error instanceof NativeHostError); assert.equal(error.code, cause.code()); assert.equal(error.packageKey, key);
    assert.equal(error.message, String(cause).replace('TextFileError:', 'WritingError:'));
  }
  const original = new Error('synthetic IO failure'), cause = textFileError(original);
  const error: unknown = Reflect.apply(FileOperation.prototype.fileError, {key}, [cause]);
  assert.ok(error instanceof NativeHostError); assert.equal(error.code, 'storage_error'); assert.match(error.message, /synthetic IO failure/u);
  assert.equal(cause.cause, original);
});

test('catalog query preserves large current revision in both owned Notes and native rejection diagnostics', async () => {
  const problem = {kind: 'catalogChanged', currentRevision: revision} as const;
  const note = notesProblem(problem), command = new NotesCommandError(note);
  assert.equal(note.currentRevision, revision); assert.equal(command.currentRevision, revision); assert.equal(command.code, 'revision_conflict');
  const query = {category: 'all', view: 'active', limit: 20n, cursor: null, search: null, sort: null};
  let released = false;
  const service = {async projectOperation() {return {[Symbol.dispose]() {released = true;}};}, async projectDecision(packageKey: string, outer: Input) {
    assert.equal(packageKey, key); assert.equal(outer.kind, 'catalogQuery');
    if (outer.kind !== 'catalogQuery') throw new Error('wrong outer request');
    assert.deepEqual(outer.input, {phase: 'prepare', query});
    return native({kind: 'catalogQuery', decision: {phase: 'rejected', problem}}, outer);
  }};
  await assert.rejects(Reflect.apply(queryCatalog, undefined, [{}, service, {}, key, query]),
    cause => cause instanceof NativeHostError && cause.code === 'revision_conflict' && cause.currentRevision === revision
      && cause.instanceId === 'instance-0' && cause.requestId === 'request-0' && typeof cause.operationId === 'string');
  assert.equal(released, true);
});
