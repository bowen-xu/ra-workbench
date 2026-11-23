import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir, mkdtemp, realpath, rm, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {mkfifo} from '../original/runtime-plugins/native/staging-platform-node.mts';
import {openDatabase} from '../original/notes/document-save-fixture.mts';
import sqlite3 from '@appthreat/sqlite3';
import {CatalogError} from '@research-assistant/agent-core/conversation';
import {QueueError} from '@research-assistant/agent-core/input-queue';
import {SubmissionError} from '@research-assistant/agent-core/submission';
import {AiError} from '../../src/ai/error.mts';
import {SemanticIndexError, KnowledgeError, ConceptRetrievalError} from '../../src/ai/knowledge-contracts.mts';
import {AnalysisSupportError} from '../../src/ai/analysis-support.mts';
import {VectorError} from '../../src/semantic-engine/error.mts';
import {StorageError} from '../../src/storage/error.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {Error as HistoryError} from '../../src/runtime-plugins/literature-analysis/failure.mts';
import {AnalysisError} from '../../src/runtime-plugins/literature-analysis/error.mts';
import {originalError} from '../../src/runtime-plugins/literature-analysis/commands.mts';
import {original as retrievalError} from '../../src/runtime-plugins/literature-retrieval/failure.mts';
import {QueueStorageError} from '../../src/agent/repository/input-queue.mts';
import {submissionError} from '../../src/agent/repository/input-queue/admission.mts';
import {domain as compactDomain, writing as compactWriting} from '../../src/agent/repository/input-queue/queued-compaction.mts';
import {domain as cancelDomain} from '../../src/agent/repository/input-queue/cancel-preview.mts';
import {submission as previewSubmission, writing as previewWriting} from '../../src/agent/repository/input-queue/preview-prepare.mts';
import {SqlMutationError} from '../../src/data-interface/sql-immediate/types.mts';
import {WritingSubmissionError} from '../../src/agent/writing-submission.mts';
import {ForkRequest, execute, executeStatus} from '../../src/agent/fork-commands.mts';
import {BindingDto, CatalogMutationCommandError, CatalogCommandError} from '../../src/agent/catalog-commands.mts';
import {SqliteConversationCatalog} from '../../src/agent/repository/catalog.mts';

function code(value: SqlMutationError): CatalogError['code'] {
  assert.equal(value.kind, 'Domain'); assert.ok(value.original instanceof CatalogError); return value.original.code;
}
const foreign = () => [new Error('foreign'), null, undefined, Symbol('foreign'), {kind: 'Input', code: 'Conflict', original: new SubmissionError('Conflict')}];

test('shared queue mappings preserve the original finite input and storage classifications', () => {
  for (const [input, expected] of [['Invalid', 'InvalidInput'], ['Conflict', 'Conflict'], ['Busy', 'Busy'], ['Paused', 'Busy'], ['Capacity', 'TooLarge']] as const) {
    const error = QueueStorageError.fromQueue(new QueueError(input));
    assert.equal(code(compactDomain(error)), expected); assert.equal(code(cancelDomain(error)), expected);
  }
  for (const [input, expected] of [['Closed', 'NotFound'], ['Corrupt', 'Corrupt'], ['Storage', 'Unavailable']] as const) {
    assert.equal(code(compactDomain(new QueueStorageError(input))), expected); assert.equal(code(cancelDomain(new QueueStorageError(input))), expected);
  }
});

test('preview and compaction retain the original submission and unbound refusal codes', () => {
  for (const input of ['Conflict', 'InvalidInput', 'Corrupt', 'Unavailable'] as const) {
    const error = new SubmissionError(input), writing = new WritingSubmissionError('Input', error);
    assert.equal(code(previewSubmission(error)), input); assert.equal(code(compactWriting(writing)), input); assert.equal(code(previewWriting(writing)), input);
    const queue = submissionError(error);
    assert.equal(queue.kind, input === 'Conflict' || input === 'InvalidInput' ? 'Queue' : input === 'Corrupt' ? 'Corrupt' : 'Storage');
  }
  assert.equal(code(compactWriting(new WritingSubmissionError('Unbound'))), 'NotFound');
  assert.equal(code(previewWriting(new WritingSubmissionError('Unbound'))), 'NotFound');
});

test('queue conversion entries reject foreign failures without consuming their identity', () => {
  const entries = [compactDomain, cancelDomain, submissionError, previewSubmission, compactWriting, previewWriting];
  for (const error of foreign()) for (const convert of entries) assert.throws(() => convert(error), value => Object.is(value, error));
  const invalid = new WritingSubmissionError('Input', {code: 'Conflict'});
  for (const convert of [compactWriting, previewWriting]) assert.throws(() => convert(invalid), value => value === invalid);
});

test('semantic conversion retains all original vector categories and the owned knowledge cause', () => {
  for (const kind of ['InvalidInput', 'EngineLoad', 'EngineAbiMismatch', 'EngineProtocol', 'EngineOperation', 'WorkerUnavailable'] as const) {
    const error = new VectorError(kind, 'safe detail'), index = SemanticIndexError.fromVector(error), knowledge = KnowledgeError.fromSemanticIndex(index);
    assert.equal(index.kind, kind); assert.equal(index.detail, error.detail); assert.equal(knowledge.kind, 'SemanticIndex'); assert.equal(knowledge.detail, index); assert.equal(knowledge.cause, index);
  }
});

test('history conversion retains actual AI, Native and storage error owners', () => {
  const ai = new AiError('TemporaryUnavailable'), native = NativeHostError.new('source_unavailable', 'safe');
  native.packageKey = 'package'; native.requestId = 'native-request'; native.instanceId = 'instance';
  assert.deepEqual(HistoryError.from(ai).value, {kind: 'Original', error: ai});
  const history = HistoryError.from(native); assert.deepEqual(history.value, {kind: 'Native', error: native});
  assert.equal(history.intoAi('package').kind, 'NativeWorkflow'); assert.equal(native.requestId, 'native-request');
  const storage = new StorageError('Database'), wrapped = HistoryError.from(storage).value;
  assert.equal(wrapped.kind, 'Original'); if (wrapped.kind !== 'Original') throw new Error('wrong history owner');
  assert.equal(wrapped.error.kind, 'Storage'); assert.equal(wrapped.error.detail, storage);
});

test('analysis conversion retains the original database, validation and Core AI causes', () => {
  const db = new Error('synthetic database failure'), ai = new AiError('Canceled'), support = new AnalysisSupportError(ai);
  assert.equal(originalError(new AnalysisError('Database', db)).databaseError, db);
  const input = originalError(new AnalysisError('InvalidInput', 'safe input')); assert.equal(input.kind, 'InvalidInput'); assert.equal(input.detail, 'safe input');
  assert.equal(originalError(new AnalysisError('TemporaryUnavailable')).kind, 'TemporaryUnavailable');
  assert.equal(originalError(new AnalysisError('Core', support)), ai);
  for (const [context, expected] of [['invalidInput', 'InvalidInput'], ['conflict', 'InvalidInput'], ['budget', 'InvalidInput'], ['unavailable', 'TemporaryUnavailable'], ['corrupt', 'TemporaryUnavailable']] as const) assert.equal(AnalysisSupportError.paperContext(context).intoAiError().kind, expected);
});

test('retrieval error conversion preserves its original public codes and safe messages', () => {
  for (const [kind, expected] of [['InvalidInput', 'invalid_input'], ['NotFound', 'not_found'], ['Expired', 'expired'], ['QueryMismatch', 'query_mismatch'], ['AlreadyConsumed', 'already_consumed'], ['Database', 'storage_error'], ['Storage', 'storage_error'], ['SemanticIndex', 'semantic_index_unavailable'], ['Provider', 'provider_unavailable'], ['WorkerUnavailable', 'worker_unavailable'], ['Canceled', 'canceled']] as const) {
    const error = new ConceptRetrievalError(kind, 'safe'); assert.deepEqual(retrievalError(error), {code: expected, message: error.message});
  }
});

test('semantic, history, analysis and retrieval entries leave foreign exceptions with the original owner', () => {
  const entries = [SemanticIndexError.fromVector, KnowledgeError.fromSemanticIndex, HistoryError.from, originalError, retrievalError, AnalysisSupportError.paperContext];
  for (const error of foreign()) for (const convert of entries) assert.throws(() => convert(error), value => Object.is(value, error));
  assert.throws(() => AnalysisSupportError.paperContext('not-a-paper-context-error'), value => value === 'not-a-paper-context-error');
});

test('fork decode keeps real domain errors and preserves unexpected exceptions before any SQL', async t => {
  const db = new sqlite3.Database(':memory:'); t.after(() => db.close()); const catalog = new SqliteConversationCatalog(db);
  const nil = '00000000-0000-0000-0000-000000000000', invalid = new ForkRequest(nil, nil, nil, new BindingDto('note', 'note'));
  for (const run of [execute, executeStatus]) await assert.rejects(() => run(catalog, invalid), cause => cause instanceof CatalogMutationCommandError && cause.kind === 'Domain' && cause.original instanceof CatalogCommandError && cause.original.kind === 'InvalidInput');
  for (const error of foreign()) {
    const request = new ForkRequest(nil, nil, nil, new BindingDto('note', 'note'));
    t.mock.method(request, 'decode', () => {throw error;});
    for (const run of [execute, executeStatus]) await assert.rejects(() => run(catalog, request), cause => Object.is(cause, error));
  }
});


test('the shared original notes fixture supplies real projection callbacks before migration', async () => {
  const db = await openDatabase();
  try {assert.equal((await db.get("select ra_note_fold_v1('Alpha') as value"))?.value, 'alpha'); assert.equal((await db.get('select cast(9007199254740993 as integer) as value'))?.value, 9007199254740993n);}
  finally {await db.close();}
});

test('the shared Unix FIFO fixture preserves the original requested mode and existing default', {skip: process.platform === 'win32'}, async t => {
  await mkdir(join(process.cwd(), '.tmp'), {recursive: true});
  const root = await realpath(await mkdtemp(join(process.cwd(), '.tmp/domain-fifo-'))); t.after(() => rm(root, {recursive: true, force: true}));
  for (const mode of [undefined, 0o600, 0o700]) {const file = join(root, String(mode)); if(mode === undefined)mkfifo(file); else mkfifo(file,mode); const value = await stat(file); assert.equal(value.isFIFO(), true); assert.equal(value.mode & 0o777, (mode ?? 0o400) & ~process.umask());}
});
