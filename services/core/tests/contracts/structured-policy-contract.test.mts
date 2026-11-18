import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {CandidateValidationErrorSerde} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import type {UnreviewedSelectionInputV1} from '@research-assistant/workbench-backend-sdk/review-selection';
import {StaticHbsSources, ValidationHbsSources, type HbsNeed} from '../../src/hbs-storage/boundary.mts';
import {policySource, readingEvidenceSource, evidenceWith, validateWith, validateManyWith, bundle, SourceReadFailure, Flow} from '../../src/ai/structured-resource-validation.mts';
import {AiError} from '../../src/ai/error.mts';
import type {GenerationPolicySource} from '../../src/ai/generation-policy.mts';
import type {PaperReadingSource} from '../../src/ai/paper-reading-source.mts';
import type {SnapshotEvidenceRow} from '../../src/ai/paper-reading-contracts.mts';
import type {AiEvidenceBundle} from '../../src/ai/model.mts';
import {PrefixPolicy, RuntimeHbsSources} from '../../src/runtime-plugins/literature-hbs/policy.mts';
import {validateWriteWith} from '../../src/structured-resources/validation.mts';
import type {Resource} from '../../src/structured-resources/model.mts';
import type {Connection} from '../../src/storage/connection.mts';

function unused(): never {throw new Error('Synthetic fixture callback must not be invoked');}
function generation(overrides: Pick<GenerationPolicySource, 'editableTemplate' | 'structured' | 'unreviewedFields'>): GenerationPolicySource {
  return {executeSuggestions: unused, executeResearchTask: unused, taskShape: unused, taskScope: unused, matrixContext: unused,
    evidencePreview: unused, evidencePersist: unused, executeOverview: unused, runDocling: unused, prepareSubmission: unused,
    generated: unused, revised: unused, decodeValue: unused, templateResolve: unused, ...overrides};
}
function reading(overrides: Pick<PaperReadingSource, 'validationLatestSnapshot' | 'snapshotHash' | 'snapshotEvidenceRows'>): PaperReadingSource {
  return {attachmentPath: unused, prepare: unused, snapshotReady: unused, build: unused, persist: unused, load: unused,
    recanonicalize: unused, preview: unused, latest: unused, itemGeometry: unused, frozenEvidenceBelongs: unused, saveImages: unused, validateImages: unused, ...overrides};
}
const pass = generation({editableTemplate: value => value, structured: (_kind, value) => value, unreviewedFields: requested => requested});
const emptyReading = reading({validationLatestSnapshot: async () => null, snapshotHash: async () => null, snapshotEvidenceRows: async () => []});
async function database(t: TestContext): Promise<Connection> {
  const db = await sqlite3.open(':memory:'); db.configure('integerMode', 'bigint'); t.after(() => db.close());
  await db.exec('create table ai_evidence_items(id text,paper_id text,citation_key text,attachment_id text,content_sha256 text,page_index integer,quote_exact text,created_at text); create table ai_evidence_bundles(id text,run_id text)');
  return db;
}
function requested(run: () => unknown): HbsNeed {
  let caught: unknown; try {run();} catch (cause) {caught = cause;}
  assert.ok(caught instanceof Flow); assert.equal(caught.kind, 'need'); return caught.need;
}

test('static sources adapt the original callbacks and retain selection, source identity and settlement mode', async t => {
  const db = await database(t), value = Object.freeze({kind: 'synthetic', revision: 9007199254740993n}), evidence = bundle('evidence', 'fixture', []);
  const request: UnreviewedSelectionInputV1 = {resourceId: 'fixture', resourceRevision: 1n, pendingFieldIds: ['a'], protectedFieldIds: ['b'], reviewedFieldIds: ['c']};
  const calls: string[] = [];
  const source = generation({editableTemplate(input) {assert.equal(input, value); calls.push('template'); return input;}, structured(kind, input, supplied) {assert.equal(kind, 'portrait'); assert.equal(input, value); assert.equal(supplied, evidence); calls.push('structured'); return input;}, unreviewedFields(pending, protected_, reviewed) {assert.equal(pending, request.pendingFieldIds); assert.equal(protected_, request.protectedFieldIds); assert.equal(reviewed, request.reviewedFieldIds); calls.push('selection'); return pending;}});
  const sources = new StaticHbsSources(source, emptyReading), policy = sources.policyOnly();
  assert.equal(policy.validateEditableTemplate(value), value); assert.equal(policy.validate('portrait', value, evidence), value);
  assert.deepEqual(policy.selectUnreviewed(request), ['a']); assert.deepEqual(calls, ['template', 'structured', 'selection']);
  assert.equal(sources.require().policy, policy); assert.equal(sources.require().reading, sources.require().reading);
  assert.equal(await sources.require().reading.validationLatestSnapshot(db, 'paper'), null);
  assert.equal(sources.eagerValidationSources(), true); assert.equal(sources.explicitSettlement(), false);
  const custom = {...policy, fixtureIdentity: 'exact policy'};
  const borrowed = new ValidationHbsSources({policy: custom, reading: sources.require().reading});
  assert.equal(borrowed.policyOnly(), custom); assert.equal(borrowed.policyOnly().fixtureIdentity, 'exact policy');
  assert.equal(borrowed.require().policy, custom); assert.equal(borrowed.eagerValidationSources(), false); assert.equal(borrowed.explicitSettlement(), true);
});

test('static missing-source gates remain failures while runtime missing sources remain a pause', () => {
  const original = (message: string) => (cause: unknown) => cause instanceof Flow && cause.kind === 'fail' && cause.failure.error === message;
  assert.throws(() => new StaticHbsSources(null, null).require(), original('CAPABILITY_UNAVAILABLE: literature_library.generation_policy_source'));
  const templateOnly = new StaticHbsSources(pass, null); assert.deepEqual(templateOnly.policyOnly().validateEditableTemplate({ok: true}), {ok: true});
  assert.throws(() => templateOnly.require(), original('CAPABILITY_UNAVAILABLE: literature_library.paper_reading_source'));
  const runtime = new RuntimeHbsSources();
  assert.equal(runtime.policyOnly(), runtime.policy); assert.equal(runtime.eagerValidationSources(), false); assert.equal(runtime.explicitSettlement(), true);
  assert.throws(() => runtime.require(), cause => cause instanceof Flow && cause.kind === 'need' && cause.need.kind === 'sources');
});

test('static policy and source errors retain original classification without exposing source error text', async t => {
  const db = await database(t), error = new AiError('InvalidInput', 'Synthetic structured rejection');
  const policy = policySource(generation({editableTemplate() {throw 'Synthetic template rejection';}, structured() {throw error;}, unreviewedFields: unused}));
  assert.throws(() => policy.validateEditableTemplate(null), cause => cause instanceof Flow && cause.kind === 'fail' && cause.failure.error instanceof AiError && cause.failure.error.kind === 'InvalidInput' && cause.failure.error.message === 'Synthetic template rejection');
  assert.throws(() => policy.validate('portrait', null, bundle('', '', [])), cause => cause instanceof Flow && cause.kind === 'fail' && cause.failure.error === error);
  const failed = async (): Promise<never> => {throw new Error('Synthetic private source error');};
  const source = readingEvidenceSource(reading({validationLatestSnapshot: failed, snapshotHash: failed, snapshotEvidenceRows: failed}));
  for (const pending of [source.validationLatestSnapshot(db, 'paper'), source.snapshotHash(db, 'snapshot', 'paper'), source.snapshotEvidenceRows(db, 'snapshot')]) {
    await assert.rejects(pending, cause => cause instanceof SourceReadFailure && cause.data === null && cause.message === 'source read failed');
  }
});

test('evidence assembly preserves source order, duplicate sources, exact pages and anchor status', async t => {
  const db = await database(t), sha = 'a'.repeat(64), rows: Readonly<Record<string, readonly SnapshotEvidenceRow[]>> = {
    first: Object.freeze([Object.freeze(['first-item', 'pdf', sha, 9007199254740993n, 'Synthetic first', sha] as const)]),
    second: Object.freeze([Object.freeze(['second-item', 'pdf', sha, 2n, 'Synthetic second', 'other'] as const)]),
    missing: Object.freeze([Object.freeze(['missing-item', 'pdf', sha, 3n, 'Synthetic missing', ''] as const)]),
  };
  const source = reading({validationLatestSnapshot: async () => 'missing', snapshotHash: async (_db, id, paper) => paper === 'paper' && rows[id] ? sha : null, snapshotEvidenceRows: async (_db, id) => rows[id] ?? []});
  await db.run("insert into ai_evidence_items values('legacy','paper','legacy-key','pdf',?1,4,'Synthetic legacy','now')", sha);
  const selected = await evidenceWith(readingEvidenceSource(source), db, 'paper', null);
  assert.deepEqual(selected.items.map(item => [item.id, item.currentAnchorStatus]), [['missing-item', 'missing'], ['legacy-key', 'page_level']]);
  let observed: AiEvidenceBundle | undefined;
  const policy = policySource(generation({editableTemplate: unused, structured(_kind, value, evidence) {observed = evidence; return value;}, unreviewedFields: unused}));
  const sources = {policy, reading: readingEvidenceSource(source)}, value = Object.freeze({synthetic: 1n});
  assert.equal(await validateManyWith(sources, db, 'paper', 'portrait', value, ['first', 'second', 'first']), value);
  assert.ok(observed); assert.equal(observed.id, 'first');
  assert.deepEqual(observed.items.map(item => [item.id, item.pageIndex, item.currentAnchorStatus]), [['first-item', 9007199254740993n, 'page_level'], ['second-item', 2n, 'stale'], ['first-item', 9007199254740993n, 'page_level']]);
  await assert.rejects(validateWith(sources, db, 'other-paper', 'portrait', value, 'first'), cause => cause instanceof Flow && cause.kind === 'fail' && cause.failure.error instanceof AiError && cause.failure.error.kind === 'InvalidInput');
});

test('saved anchor evidence retains original prefix, suffix, ownership and stale classification', async t => {
  const db = await database(t), sha = 'a'.repeat(64);
  await db.exec('create table attachments(id text,content_sha256 text); create table source_anchors(id text,item_id text,attachment_id text,content_sha256 text,page_index integer,quote_exact text,quote_prefix text,quote_suffix text)');
  await db.run("insert into attachments values('pdf','different')");
  await db.run("insert into source_anchors values('anchor','paper','pdf',?1,9007199254740993,'Synthetic quote','prefix','suffix')", sha);
  const selected = await evidenceWith(readingEvidenceSource(emptyReading), db, 'paper', 'anchor:anchor'), item = selected.items[0]; assert.ok(item);
  assert.deepEqual([item.anchorId, item.quotePrefix, item.quoteSuffix, item.currentAnchorStatus, item.pageIndex], ['anchor', 'prefix', 'suffix', 'stale', 9007199254740993n]);
  await assert.rejects(evidenceWith(readingEvidenceSource(emptyReading), db, 'other-paper', 'anchor:anchor'));
});

test('Core template validation decodes UTF-8 JSON and preserves the static template-only path', async t => {
  const db = await database(t), value = {kind: 'reading_template_v1', schemaVersion: 1n, name: '合成模板 🧪', fields: []};
  const resource: Resource = {id: 'fixture', kind: 'readingTemplate', paperId: null, sourceUri: 'source://agents/fixture', title: 'Fixture', revision: 0n, content: null, reviewBaseline: null, reviewedFieldIds: [], pendingFieldIds: [], templateRef: null, draft: null};
  const raw = Buffer.from(encodeCanonicalJsonValue(value)).toString();
  assert.deepEqual(await validateWriteWith(new StaticHbsSources(pass, null), db, resource, raw, null, true), value);
  await assert.rejects(validateWriteWith(new StaticHbsSources(pass, null), db, resource, '{invalid', null, true), cause => cause instanceof Flow && cause.kind === 'fail' && Array.isArray(cause.failure.error));
});

test('runtime validation replays only the matching prefix and preserves exact JSON and rejection identity', () => {
  const policy = new PrefixPolicy(), value: JsonValue = {synthetic: 9007199254740993n, decimal: 1.0}, origin = {packageKey: 'synthetic-package', instanceId: 'synthetic-instance', nativeRequestId: 'synthetic-request'};
  const templateNeed = requested(() => policy.validateEditableTemplate(value));
  assert.ok(templateNeed.kind === 'editableTemplate'); assert.equal(templateNeed.slot, 0n);
  assert.equal(policy.storeTemplate(0n, templateNeed.input, {Ok: value}, origin), true); policy.restart();
  const accepted = policy.validateEditableTemplate(value); assert.deepEqual(accepted, value); assert.notEqual(accepted, value);
  const evidence = bundle('fixture', 'synthetic', []), structuredNeed = requested(() => policy.validate('portrait', value, evidence));
  assert.ok(structuredNeed.kind === 'structured'); assert.equal(structuredNeed.slot, 1n);
  const rejected = CandidateValidationErrorSerde.decode(Buffer.from('{"kind":"validation","detail":{"path":"$.synthetic","message":"Synthetic rejection"}}'));
  assert.equal(policy.store(1n, structuredNeed.input, {Err: rejected}, origin), true); policy.restart(); policy.validateEditableTemplate(value);
  assert.throws(() => policy.validate('portrait', value, evidence), cause => cause instanceof Flow && cause.kind === 'fail' && cause.failure.error instanceof AiError && cause.failure.error.kind === 'Validation' && cause.failure.error.message === '$.synthetic: Synthetic rejection' && cause.failure.cause.kind === 'nativeRejection' && cause.failure.cause.origin.nativeRequestId === origin.nativeRequestId);
  policy.restart(); const changed = requested(() => policy.validateEditableTemplate({changed: true}));
  assert.ok(changed.kind === 'editableTemplate'); assert.equal(changed.slot, 0n); assert.equal(policy.storeTemplate(0n, changed.input, {Ok: {changed: true}}, origin), true);
});

test('both public candidate rejection variants retain their original error fields', () => {
  const invalid = AiError.fromCandidateValidation(CandidateValidationErrorSerde.decode(Buffer.from('{"kind":"invalidInput","detail":"Synthetic invalid input"}')));
  assert.equal(invalid.kind, 'InvalidInput'); assert.equal(invalid.message, 'Synthetic invalid input');
  const validation = AiError.fromCandidateValidation(CandidateValidationErrorSerde.decode(Buffer.from('{"kind":"validation","detail":{"path":"$.field","message":"Synthetic invalid value"}}')));
  assert.equal(validation.kind, 'Validation'); assert.equal(validation.message, '$.field: Synthetic invalid value');
});
