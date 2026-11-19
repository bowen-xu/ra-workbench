import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PdfImportCandidateSerde} from '@research-assistant/workbench-backend-sdk/pdf-import';
import {RuntimePluginError} from '../../src/runtime-plugins/index.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import {DataError} from '../../src/data-interface/error.mts';
import {StorageError} from '../../src/storage/error.mts';
import {ImportJobsProgress} from '../../src/runtime-plugins/literature-import-jobs/failure.mts';
import {ImportJobsResources} from '../../src/runtime-plugins/literature-import-jobs/resources.mts';
import {PdfImportResources} from '../../src/runtime-plugins/literature-pdf-import/resources.mts';
import {AttachmentResources} from '../../src/runtime-plugins/literature-attachments/resources.mts';
import {Resource} from '../../src/runtime-plugins/literature-catalog/save/resources.mts';
import {bibtex} from '../../src/runtime-plugins/literature-import-jobs/execute.mts';
import {bind, clearPrevious} from '../../src/runtime-plugins/literature-trace/service/pdf-import.mts';
import {ownerError} from '../../src/runtime-plugins/literature-trace/service/import-jobs.mts';
import {doclingAttachmentPath} from '../../src/runtime-plugins/literature-trace/service/attachments.mts';
import {fullPlan} from './metadata-duplicate-fixture.mts';
import {fixture, rejected, job, rejectedBibtex} from './import-service-execution-fixture.mts';

test('public attachment entry retains Core file execution and read-only calls avoid Native startup', async t => {
  const f = await fixture(t);
  const attached = await f.owner.attachments(f.store, f.key, {kind: 'attach', itemId: 'item', path: f.filename});
  assert.equal(attached.kind, 'attachment'); if (attached.kind !== 'attachment') return assert.fail();
  assert.equal(f.starts(), 1); assert.equal(f.calls.length, 0);
  const id = attached.value.id;
  const read = await f.owner.attachments(f.store, f.key, {kind: 'read', attachmentId: id});
  assert.deepEqual(read, {kind: 'bytes', value: f.bytes});
  assert.deepEqual(await f.owner.attachments(f.store, f.key, {kind: 'getState', itemId: 'item', attachmentId: id}), {kind: 'state', value: null});
  assert.deepEqual(await f.owner.attachments(f.store, f.key, {kind: 'isIndexed', attachmentId: id}), {kind: 'indexed', value: false});
  assert.equal(f.starts(), 1); assert.equal(f.held(), 0); assert.equal(f.retained.size, 0);
  f.respond(async input => {
    assert.equal(input.kind, 'prepareLiteratureAttachment'); if (input.kind !== 'prepareLiteratureAttachment' || input.input.kind !== 'rename') return assert.fail();
    return {kind: 'literatureAttachmentPreparation', outcome: {status: 'ready', plan: {kind: 'rename', request: input.input.request, displayName: 'renamed.pdf'}}};
  });
  assert.deepEqual(await f.owner.attachments(f.store, f.key, {kind: 'rename', itemId: 'item', attachmentId: id, displayName: 'renamed.pdf'}), {kind: 'done'});
  assert.equal((await f.db.get('SELECT display_name FROM attachments WHERE id=?', [id]))?.display_name, 'renamed.pdf');
});

test('attachment resource diagnostics preserve typed failures and classify unexpected execution separately', async t => {
  const f = await fixture(t), typed = RuntimePluginError.new('runtime_plugin_resource_changed', 'safe resource diagnostic');
  const load = t.mock.method(AttachmentResources, 'load', async () => {throw typed;});
  const first = await rejected(() => f.owner.attachments(f.store, f.key, {kind: 'read', attachmentId: 'missing'}));
  assert.ok(first instanceof NativeHostError); assert.equal(first.code, typed.code); assert.equal(first.packageKey, f.key);
  load.mock.mockImplementation(async () => {throw Symbol('unexpected loader unwind');});
  const second = await rejected(() => f.owner.attachments(f.store, f.key, {kind: 'read', attachmentId: 'missing'}));
  assert.ok(second instanceof NativeHostError); assert.equal(second.code, 'plugin_host_accept_failed'); assert.equal(second.packageKey, f.key);
  assert.equal(f.starts(), 0);
});

test('AppStore connection converts the original typed DataError and preserves unexpected rejection identity', async t => {
  const f = await fixture(t), typed = new DataError('Unavailable'), mock = t.mock.method(f.database, 'lock', async () => {throw typed;});
  const error = await rejected(() => f.store.connection()); assert.ok(error instanceof StorageError); assert.equal(error.kind, 'DataInterface'); assert.equal(error.cause, typed);
  const original = Symbol('unwind'); mock.mock.mockImplementation(async () => {throw original;});
  assert.equal(await rejected(() => f.store.connection()), original);
});

test('Core Docling attachment path maps original missing-file errors and preserves unexpected loader identity', async t => {
  const f = await fixture(t);
  const error = await rejected(() => doclingAttachmentPath(f.owner, f.db, f.key, f.objects, 'missing'));
  assert.ok(error instanceof NativeHostError); assert.equal(error.code, 'not_found'); assert.equal(error.packageKey, f.key);
  const original = Symbol('unexpected resource unwind'); t.mock.method(AttachmentResources, 'loadContentPath', async () => {throw original;});
  assert.equal(await rejected(() => doclingAttachmentPath(f.owner, f.db, f.key, f.objects, 'missing')), original);
  assert.equal(f.starts(), 0);
});

test('attachment owner diagnostics preserve DataError category and classify unexpected execution as unknown', async t => {
  const f = await fixture(t), typed = new DataError('Pair'), mock = t.mock.method(f.database, 'lock', async () => {throw typed;});
  const first = await rejected(() => f.owner.attachments(f.store, f.key, {kind: 'read', attachmentId: 'missing'}));
  assert.ok(first instanceof NativeHostError); assert.equal(first.code, 'storage_error'); assert.match(first.message, /DATA_RUNTIME_PAIR_INVALID/u);
  mock.mock.mockImplementation(async () => {throw Symbol('unexpected owner unwind');});
  const second = await rejected(() => f.owner.attachments(f.store, f.key, {kind: 'read', attachmentId: 'missing'}));
  assert.ok(second instanceof NativeHostError); assert.equal(second.code, 'db_query_worker_failed'); assert.equal(second.attachments?.progress.sql, 'unknown');
});

test('identity adapters bind only actual Native errors and clear only the preceding request', async t => {
  const f = await fixture(t), error = f.host.error('storage_error', 'safe');
  assert.equal(bind(f.host, error), error); assert.equal(error.instanceId, f.instance); assert.equal(error.requestId, '0');
  assert.equal(clearPrevious(error, [f.instance, 'older']), error); assert.equal(error.requestId, '0');
  assert.equal(clearPrevious(error, [f.instance, '0']), error); assert.equal(error.requestId, null);
  for (const original of [null, undefined, Symbol('unwind'), new Error('unwind')]) {
    assert.throws(() => bind(f.host, original), cause => cause === original);
    assert.throws(() => clearPrevious(original, [f.instance, '0']), cause => cause === original);
    assert.throws(() => ownerError(original), cause => cause === original);
  }
  assert.equal(ownerError(new DataError('Pair')).message, 'Core数据拥有者不可用：DATA_RUNTIME_PAIR_INVALID');
});

test('public BibTeX entry commits the original header and per-result SQL before projection', async t => {
  const f = await fixture(t), draft = {...fullPlan().plan.input.draft, id: null}, plan = rejectedBibtex(draft);
  f.respond(async input => {
    if (input.kind === 'prepareBibtex') {assert.deepEqual(input.input.inputs[0]?.draft, draft); return {kind: 'bibtexPreparation', outcome: {status: 'ready', plan}};}
    assert.equal(input.kind, 'projectImportJobs'); if (input.kind !== 'projectImportJobs' || input.input.kind !== 'job') return assert.fail();
    assert.equal((await f.db.get('SELECT state FROM import_jobs WHERE id=?', [input.input.expectedId]))?.state, 'failed');
    return {kind: 'importJobsProjection', outcome: {status: 'success', result: {kind: 'job', job: {...job(input.input.expectedId, 'failed'), sourceKind: 'bibtex'}}}};
  });
  const value = await f.owner.applyImportJobs(f.database, f.key, {kind: 'bibtex', drafts: [draft]});
  assert.equal(value.kind, 'job'); assert.deepEqual(f.calls.map(call => call.kind), ['prepareBibtex', 'projectImportJobs']);
  const row = await f.db.get('SELECT raw_input,state,error_message FROM import_results');
  assert.deepEqual(row, {raw_input: plan.entries[0]?.rawInput, state: 'failed', error_message: 'empty title'});
  assert.equal(f.db.inTransaction, false); assert.equal(f.held(), 0); assert.equal(f.recoveries(), 0);
});

test('unexpected BibTeX save unwind fences the guard and never projects or rewrites the pending result', async t => {
  const f = await fixture(t), draft = {...fullPlan().plan.input.draft, id: null}, original = Symbol('original save unwind');
  const saved = fullPlan().plan.save; assert.equal(saved.kind, 'planned'); if (saved.kind !== 'planned') return assert.fail();
  const plan = {...rejectedBibtex(draft), entries: [{...rejectedBibtex(draft).entries[0]!, save: {kind: 'planned' as const, plan: {...saved.plan, item: {...saved.plan.item, id: null}}}}]};
  f.respond(async input => {assert.equal(input.kind, 'prepareBibtex'); return {kind: 'bibtexPreparation', outcome: {status: 'ready', plan}};});
  t.mock.method(Resource.prototype, 'write', async () => {throw original;});
  const error = await rejected(() => f.owner.applyImportJobs(f.database, f.key, {kind: 'bibtex', drafts: [draft]}));
  assert.ok(error instanceof NativeHostError); assert.equal(error.code, 'storage_error'); assert.equal(error.importJobs?.outcome, 'unknown');
  assert.ok(f.recoveries() >= 1); assert.equal(f.calls.length, 1);
  assert.equal((await f.db.get('SELECT state FROM import_results'))?.state, 'pending'); assert.equal(f.db.inTransaction, true);
});

test('BibTeX rejects a busy host immediately while read-only import jobs wait on the same guard', async t => {
  const f = await fixture(t), slot = await f.owner.hostMutex.acquire(), draft = {...fullPlan().plan.input.draft, id: null};
  try {
    const error = await rejected(() => f.owner.applyImportJobs(f.database, f.key, {kind: 'bibtex', drafts: [draft]}));
    assert.ok(error instanceof NativeHostError); assert.equal(error.code, 'plugin_host_busy'); assert.equal(f.starts(), 0);
  } finally {slot.release();}
  const busy = await f.owner.hostMutex.acquire(), acquire = f.owner.hostMutex.acquire.bind(f.owner.hostMutex);
  let entered: (() => void) | undefined; const queued = new Promise<void>(resolve => {entered = resolve;});
  t.mock.method(f.owner.hostMutex, 'acquire', () => {entered?.(); return acquire();});
  f.respond(async input => {
    assert.equal(input.kind, 'projectImportJobs'); if (input.kind !== 'projectImportJobs' || input.input.kind !== 'jobs') return assert.fail();
    return {kind: 'importJobsProjection', outcome: {status: 'success', result: {kind: 'jobs', jobs: []}}};
  });
  const pending = f.owner.applyImportJobs(f.database, f.key, {kind: 'list'});
  try {await queued; assert.equal(f.starts(), 0);} finally {busy.release();}
  assert.deepEqual(await pending, {kind: 'jobs', jobs: []});
});

test('BibTeX execution preserves an unexpected save rejection before the retained worker classifies it', async t => {
  const f = await fixture(t), original = Symbol('original save unwind'), draft = fullPlan().plan.input.draft, saved = fullPlan().plan.save;
  assert.equal(saved.kind, 'planned'); if (saved.kind !== 'planned') return assert.fail();
  const plan = {...rejectedBibtex(draft), entries: [{...rejectedBibtex(draft).entries[0]!, save: saved}]};
  t.mock.method(Resource.prototype, 'write', async () => {throw original;});
  const guard = await f.database.lock();
  try {assert.equal(await rejected(() => bibtex(guard, f.jobs, f.reads, f.writes, plan)), original);} finally {await guard.close();}
  assert.ok(f.recoveries() >= 1); assert.equal((await f.db.get('SELECT state FROM import_results'))?.state, 'pending');
});

test('public PDF entry returns the committed header while the retained worker drains in original order', async t => {
  const f = await fixture(t), candidate = {path: f.filename, draft: {...fullPlan().plan.input.draft, id: null}}, rawInput = new TextDecoder().decode(PdfImportCandidateSerde.encode(candidate));
  let release: (() => void) | undefined, entered: (() => void) | undefined;
  const pending = new Promise<void>(resolve => {release = resolve;}), started = new Promise<void>(resolve => {entered = resolve;});
  f.respond(async input => {
    if (input.kind === 'preparePdfImportHeader') return {kind: 'pdfImportHeaderPreparation', outcome: {status: 'ready', entries: [{candidate, inputLabel: 'synthetic PDF', rawInput}]}};
    if (input.kind === 'projectImportJobs' && input.input.kind === 'job') return {kind: 'importJobsProjection', outcome: {status: 'success', result: {kind: 'job', job: job(input.input.expectedId)}}};
    if (input.kind === 'decodePdfImportCandidate') {entered?.(); await pending; return {kind: 'pdfImportCandidateDecoded', outcome: {rawInput, candidate}};}
    if (input.kind === 'prepareSave') return {kind: 'savePlan', outcome: {kind: 'rejected', reason: {kind: 'emptyTitle'}}};
    return assert.fail('unexpected PDF RPC');
  });
  const header = await f.owner.startPdfImport(f.store, f.key, [candidate]); await started;
  assert.equal((await f.db.get('SELECT state FROM import_jobs WHERE id=?', [header.id]))?.state, 'running');
  let drained = false; const drain = f.drain().then(() => {drained = true;});
  try {await Promise.resolve(); assert.equal(drained, false);} finally {release?.();} await drain;
  assert.deepEqual(f.calls.map(call => call.kind), ['preparePdfImportHeader', 'projectImportJobs', 'decodePdfImportCandidate', 'prepareSave']);
  assert.equal((await f.db.get('SELECT state FROM import_jobs'))?.state, 'failed');
  assert.equal((await f.db.get('SELECT error_message FROM import_results'))?.error_message, '标题不能为空'); assert.equal(f.held(), 0);
});

for (const outcome of ['unknown', 'statementFailed'] as const) test(`PDF ${outcome} failure owns a progress copy and preserves header identity`, async t => {
  const f = await fixture(t), candidate = {path: f.filename, draft: {...fullPlan().plan.input.draft, id: null}}, rawInput = new TextDecoder().decode(PdfImportCandidateSerde.encode(candidate));
  const progress = new ImportJobsProgress('pdf-running'); progress.outcome = outcome; progress.jobId = null; progress.headerCommitted = null;
  const frozen = Object.freeze(progress), error = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'storage_error', 'safe worker failure'); error.importJobs = frozen;
  f.respond(async input => {
    if (input.kind === 'preparePdfImportHeader') return {kind: 'pdfImportHeaderPreparation', outcome: {status: 'ready', entries: [{candidate, inputLabel: 'synthetic PDF', rawInput}]}};
    if (input.kind === 'projectImportJobs' && input.input.kind === 'job') return {kind: 'importJobsProjection', outcome: {status: 'success', result: {kind: 'job', job: job(input.input.expectedId)}}};
    return assert.fail('worker failed before item RPC');
  });
  const write = PdfImportResources.prototype.write, writes: string[] = [];
  t.mock.method(PdfImportResources.prototype, 'write', async function (this: PdfImportResources, ...args: Parameters<typeof write>) {writes.push(args[1]); if (args[1] === 'mark-running') throw error; return write.apply(this, args);});
  const header = await f.owner.startPdfImport(f.store, f.key, [candidate]); await f.drain();
  assert.equal(frozen.jobId, null); assert.equal(frozen.headerCommitted, null); assert.notEqual(error.importJobs, frozen);
  assert.equal(error.importJobs?.jobId, header.id); assert.equal(error.importJobs?.headerCommitted, true); assert.equal(error.packageKey, f.key);
  if (outcome === 'unknown') {assert.deepEqual(writes, ['mark-running']); assert.equal((await f.db.get('SELECT state FROM import_jobs'))?.state, 'queued');}
  else {assert.deepEqual(writes, ['mark-running', 'fail-job', 'fail-pending']); assert.equal((await f.db.get('SELECT state FROM import_jobs'))?.state, 'failed');}
});
