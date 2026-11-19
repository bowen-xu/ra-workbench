import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {SnapshotProjectionInputV1Serde} from '@research-assistant/workbench-backend-sdk/paper-context';
import type {ReadingSessionRowV1, PaperAiReadingSessionSummary} from '@research-assistant/workbench-backend-sdk/paper-context-prepare';
import {PaperReadingFacts, PaperReadingImages, ReadingSupportError} from '../../src/ai/reading-support.mts';
import {PrepareRequest} from '../../src/ai/paper-reading-contracts.mts';
import {AiError} from '../../src/ai/error.mts';
import {BoundaryFailure} from '../../src/hbs-storage/boundary.mts';
import {Failure} from '../../src/ai/structured-resource-validation/flow.mts';
import {Cache, type PolicyCapture} from '../../src/runtime-plugins/literature-trace/service/paper-prepare/worker.mts';
import {Error as PreparationError} from '../../src/runtime-plugins/literature-trace/service/paper-prepare/failure.mts';
import {fixture, paper, attachment, parse, nativeOrigin, contextHash, snapshotId, need, complete, decide} from './paper-preparation-fixture.mts';

test('reading facts retain both route coordinates, typed SQL failures and exact original Docling JSON', async t => {
  const db = await sqlite3.open(':memory:'); t.after(() => db.close());
  await db.exec('create table llm_model_routes(route_kind,route_id,provider_id,model_id,reasoning_effort); create table docling_parse_runs(id,attachment_id,content_sha256,parse_status,json_content,created_at,finished_at)');
  await db.run('insert into llm_model_routes values(?1,?2,?3,?4,?5)', ['use_case', 'paper_reading_chat', 'provider', 'model', 'high']);
  const facts = new PaperReadingFacts(db);
  assert.deepEqual(await facts.selectionForRoute('use_case', 'paper_reading_chat'), {providerId: 'provider', modelId: 'model', reasoningEffort: 'high'});
  assert.equal(await facts.selectionForRoute('default', 'vision'), null);
  const source = '{"identity":9007199254740993,"float":1.0}';
  await db.run('insert into docling_parse_runs values(?1,?2,?3,?4,?5,?6,?7)', [parse, attachment, 'hash', 'success', source, 'created', 'finished']);
  assert.deepEqual(await facts.latestParseRunWithSource(attachment, 'hash'), [{id: parse, jsonContent: {identity: 9007199254740993n, float: 1}}, source]);
  await db.exec('drop table llm_model_routes');
  await assert.rejects(facts.selectionForRoute('use_case', 'paper_reading_chat'), cause => cause instanceof ReadingSupportError && cause.intoAiError().kind === 'Database');
});

test('policy cache consumes actual nested SDK rejections and refuses a changed replay basis', () => {
  const capture: PolicyCapture = {input: {imageIdentity: {contextItemId: '10', existingIds: []}}, hint: null}, cache = new Cache();
  decide(cache, capture, {rejected: {message: 'synthetic rejection'}});
  assert.throws(() => cache.policy(0, capture), cause => cause instanceof PreparationError && cause.value.kind === 'Boundary'
    && cause.value.error.failure.cause.kind === 'nativeRejection' && cause.value.error.failure.cause.origin.nativeRequestId === nativeOrigin.nativeRequestId);
  assert.throws(() => cache.policy(0, {input: {imageIdentity: {contextItemId: '2', existingIds: []}}, hint: null}),
    cause => cause instanceof PreparationError && cause.value.kind === 'Conflict');
});

test('real AppStore preparation releases each owned capture and rejects changed source witnesses', async t => {
  const f = await fixture(t), cache = new Cache(), operation = {kind: 'PortraitSources', paper, attachments: [attachment]} as const;
  const first = need(await f.run(cache, operation)); assert.equal(first.kind, 'Build'); if (first.kind !== 'Build') throw new Error('wrong need');
  cache.built = [first.input, f.prepared];
  const output = complete(await f.run(cache, operation)); assert.equal(output.kind, 'Reading');
  await f.store.query(async db => {assert.equal(db.inTransaction, false); assert.deepEqual(await db.get('select 1 as value'), {value: 1});});
  f.state.capture = {...f.state.capture, witness: {resolved: [], parseSources: ['changed']}};
  const changed = await f.run(cache, operation); assert.equal(changed.ok, false);
  if (changed.ok) throw new Error('expected source conflict'); assert.equal(changed.error.value.kind, 'Conflict');
  await f.store.query(async db => {assert.equal(db.inTransaction, false);});
});

test('reading session decisions bind the exact model route and frozen session observations', async t => {
  const f = await fixture(t), cache = f.built(), operation = {kind: 'Reading', paper, attachments: [attachment]} as const;
  await f.store.query(async db => {
    await db.run("insert into llm_provider_configs(provider_id,enabled,updated_at) values('worker-fixture',1,'synthetic')");
    await db.run("insert into llm_model_routes(route_kind,route_id,model_kind,provider_id,model_id,reasoning_effort,updated_at) values('use_case','paper_reading_chat','vision','worker-fixture','reading-model','high','synthetic') on conflict(route_kind,route_id) do update set provider_id=excluded.provider_id,model_id=excluded.model_id,reasoning_effort=excluded.reasoning_effort");
  });
  const summary: PaperAiReadingSessionSummary = {id: 'session', paperId: paper, contextSnapshotId: null, attachmentIds: [attachment], parseRunIds: [parse],
    providerId: 'worker-fixture', modelId: 'reading-model', reasoningEffort: 'high', bootstrapKind: 'default', sourceWorkflowId: null,
    sourceWorkflowRevision: 9007199254740993n, bootstrapHash: null, conceptRetrievalDefault: false, title: 'reading', status: 'idle', createdAt: 'created', updatedAt: 'updated'};
  const {attachmentIds, parseRunIds, ...stored} = summary;
  const row: ReadingSessionRowV1 = {...stored, attachmentIdsJson: JSON.stringify(attachmentIds), parseRunIdsJson: JSON.stringify(parseRunIds)};
  f.state.session = {input: {session: {row}}, latest: [[{kind: 'text', value: summary.id}]], summary: []};
  const policy = need(await f.run(cache, operation)); assert.equal(policy.kind, 'Policy'); if (policy.kind !== 'Policy') throw new Error('wrong need');
  assert.deepEqual(policy.capture.hint?.[1], {providerId: 'worker-fixture', modelId: 'reading-model', reasoningEffort: 'high'});
  decide(cache, policy.capture, {session: {session: summary}});
  const output = complete(await f.run(cache, operation)); assert.equal(output.kind, 'Reading'); if (output.kind !== 'Reading') throw new Error('wrong output');
  assert.deepEqual(output.prepared.session, summary); assert.equal(output.prepared.model?.modelId, 'reading-model');
  await f.store.query(db => db.run("update llm_model_routes set model_id='changed-model' where route_kind='use_case' and route_id='paper_reading_chat'"));
  const changed = await f.run(cache, operation); assert.equal(changed.ok, false); if (changed.ok) throw new Error('expected model basis conflict');
  assert.equal(changed.error.value.kind, 'Conflict');
  await f.store.query(async db => {
    await db.run("delete from llm_model_routes where route_kind='use_case' and route_id='paper_reading_chat'");
    await db.run("insert into llm_model_routes(route_kind,route_id,model_kind,provider_id,model_id,updated_at) values('default','vision','vision','worker-fixture','vision-fallback','synthetic') on conflict(route_kind,route_id) do update set provider_id=excluded.provider_id,model_id=excluded.model_id");
  });
  const fallback = need(await f.run(f.built(), operation)); assert.equal(fallback.kind, 'Policy'); if (fallback.kind !== 'Policy') throw new Error('wrong need');
  assert.equal(fallback.capture.hint?.[1]?.modelId, 'vision-fallback');
});

test('snapshot replay binds ready policy, projection and recaptured digest before publishing', async t => {
  const f = await fixture(t), cache = f.built(), operation = {kind: 'Snapshot', request: new PrepareRequest(paper, [attachment])} as const;
  const ready = need(await f.run(cache, operation)); assert.equal(ready.kind, 'Policy'); if (ready.kind !== 'Policy') throw new Error('wrong need');
  assert.ok('snapshotReady' in ready.capture.input); decide(cache, ready.capture, {ready: {available: true}});
  const project = need(await f.run(cache, operation)); assert.equal(project.kind, 'Project'); if (project.kind !== 'Project') throw new Error('wrong need');
  cache.projected = [project.input, f.projection]; f.state.snapshotCapture = {...f.state.snapshotCapture, existing: f.snapshot};
  const digest = need(await f.run(cache, operation)); assert.equal(digest.kind, 'Digest'); if (digest.kind !== 'Digest') throw new Error('wrong need');
  cache.digested = [digest.capture, contextHash];
  f.state.snapshotCapture = {...f.state.snapshotCapture, witness: {...f.state.snapshotCapture.witness, header: [[{kind: 'text', value: 'changed'}]]}};
  const recaptured = need(await f.run(cache, operation)); assert.equal(recaptured.kind, 'Digest'); if (recaptured.kind !== 'Digest') throw new Error('wrong need');
  cache.digested = [recaptured.capture, contextHash];
  assert.deepEqual(complete(await f.run(cache, operation)), {kind: 'Snapshot', snapshot: {schemaVersion: 1, paperId: paper, snapshotId, contextHash}});
  assert.equal(f.state.publications, 1); assert.deepEqual(f.state.digests, [contextHash]);
  const rejected = f.built(); decide(rejected, ready.capture, {ready: {available: false}});
  const unavailable = await f.run(rejected, operation); assert.equal(unavailable.ok, false); if (unavailable.ok) throw new Error('expected conflict');
  assert.equal(unavailable.error.value.kind, 'Conflict');
});

test('analysis resumes real image CAS writes once per input and sends the SDK hash map', async t => {
  const f = await fixture(t, true), cache = f.built(), bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), dataUrl = `data:image/png;base64,${bytes.toString('base64')}`;
  const operation = {kind: 'Analysis', request: new PrepareRequest(paper, [attachment], ['10', '2'].map(contextItemId => ({contextItemId, dataUrl})))} as const;
  const analysis = need(await f.run(cache, operation)); assert.equal(analysis.kind, 'Policy'); if (analysis.kind !== 'Policy') throw new Error('wrong need');
  assert.ok('analysisSources' in analysis.capture.input); decide(cache, analysis.capture, {validated: {}});
  const first = need(await f.run(cache, operation)); assert.equal(first.kind, 'Policy'); if (first.kind !== 'Policy') throw new Error('wrong need');
  decide(cache, first.capture, {validated: {}});
  const second = need(await f.run(cache, operation)); assert.equal(second.kind, 'Policy'); if (second.kind !== 'Policy') throw new Error('wrong need');
  assert.deepEqual(cache.progress(), {imageWriteStarted: true, savedImageAssetCount: 1n});
  assert.deepEqual(need(await f.run(cache, operation)), second);
  await f.store.query(async db => {assert.deepEqual(await db.get('select count from paper_worker_image_writes'), {count: 1});});
  decide(cache, second.capture, {validated: {}});
  const set = need(await f.run(cache, operation)); assert.equal(set.kind, 'Policy'); if (set.kind !== 'Policy') throw new Error('wrong need');
  assert.deepEqual(set.capture.input, {imageSet: {requestedIds: ['10', '2'], availableIds: ['10', '2']}}); decide(cache, set.capture, {validated: {}});
  const project = need(await f.run(cache, operation)); assert.equal(project.kind, 'Project'); if (project.kind !== 'Project') throw new Error('wrong need');
  const hash = createHash('sha256').update(bytes).digest('hex'); assert.deepEqual(project.input.imageHashes, {'10': hash, '2': hash});
  const wire = Buffer.from(SnapshotProjectionInputV1Serde.encode(project.input)).toString();
  assert.ok(wire.indexOf('"10":') < wire.indexOf('"2":'));
  cache.projected = [project.input, f.projection];
  const output = complete(await f.run(cache, operation)); assert.equal(output.kind, 'Analysis');
  await f.store.query(async db => {
    assert.deepEqual(await db.get('select count from paper_worker_image_writes'), {count: 2});
    assert.deepEqual((await new PaperReadingImages(db, f.store).read(hash)).bytes, bytes);
  });
  assert.deepEqual(cache.progress(), {imageWriteStarted: true, savedImageAssetCount: 2n});
});

test('known preparation failures keep boundary phase and block only unknown outcomes', async t => {
  for (const outcome of ['notStarted', 'unknown'] as const) {
    const f = await fixture(t, false, outcome === 'unknown'), boundary = new BoundaryFailure(Failure.original(new AiError('InvalidInput', 'synthetic boundary')), 'source-read', outcome);
    f.state.failure = boundary;
    const result = await f.run(new Cache(), {kind: 'PortraitSources', paper, attachments: [attachment]});
    assert.equal(result.ok, false); if (result.ok) throw new Error('expected boundary failure');
    assert.equal(result.error.value.kind, 'Boundary'); if (result.error.value.kind !== 'Boundary') throw new Error('wrong failure');
    assert.equal(result.error.value.error, boundary);
    if (outcome === 'unknown') await assert.rejects(f.store.query(async () => true)); else await f.store.query(async () => true);
  }
});

test('unexpected capture exceptions unwind through the real guarded owner and require recovery', async t => {
  const f = await fixture(t, false, true); f.state.failure = new Error('synthetic unexpected capture failure');
  await assert.rejects(f.run(new Cache(), {kind: 'PortraitSources', paper, attachments: [attachment]}),
    cause => cause instanceof PreparationError && cause.value.kind === 'Native' && cause.value.error.code === 'plugin_host_paper_preparation_unsettled');
  await assert.rejects(f.store.query(async () => true));
});

test('legacy Docling preparation starts image policy at zero and publishes through the original owner', async t => {
  const f = await fixture(t), cache = f.built(), operation = {kind: 'Docling', request: new PrepareRequest(paper, [attachment])} as const;
  const policy = need(await f.run(cache, operation)); assert.equal(policy.kind, 'Policy'); if (policy.kind !== 'Policy') throw new Error('wrong need');
  assert.deepEqual(policy.capture.input, {imageSet: {requestedIds: [], availableIds: []}}); decide(cache, policy.capture, {validated: {}});
  const project = need(await f.run(cache, operation)); assert.equal(project.kind, 'Project'); if (project.kind !== 'Project') throw new Error('wrong need');
  assert.deepEqual(project.input.imageHashes, {}); cache.projected = [project.input, f.projection];
  const output = complete(await f.run(cache, operation)); assert.equal(output.kind, 'Docling'); if (output.kind !== 'Docling') throw new Error('wrong output');
  assert.deepEqual(output.assets, new Map()); assert.deepEqual(output.prepared.attachmentStatuses, f.prepared.attachmentStatuses); assert.equal(f.state.publications, 1);
});
