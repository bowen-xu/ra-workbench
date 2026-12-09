import assert from 'node:assert/strict';
import {test} from 'node:test';
import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {LiteratureTraceService} from '../../src/runtime-plugins/literature-trace/service.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import {readingHistory} from '../../src/runtime-plugins/literature-trace/service/reading-history.mts';
import {ContextCatalogResources} from '../../src/runtime-plugins/context-catalog.mts';
import {ContextCatalogReadError} from '../../src/agent/context-catalog.mts';
import {RequestSerde, type Request} from '../../src/agent/writing-application-commands.mts';
import {fixture as attachmentFixture} from './attachment-pdf-execution-fixture.mts';
import {fixture as resourceFixture} from './duplicate-read-policies-fixture.mts';

test('reading bootstrap returns the same Err envelope as every other reading-history branch', async t => {
  const f = await attachmentFixture(t), owner = new LiteratureTraceService(new RuntimePluginCatalog(f.directory));
  const native = NativeHostError.forProfile(NativeProfile.SourceTrace, 'synthetic_bootstrap_failure', 'synthetic failure');
  native.instanceId = 'instance'; native.requestId = 'request';
  t.mock.method(owner, 'available', () => {throw native;});
  const result = await readingHistory(owner, f.store, f.key, {kind: 'bootstrap', paperId: 'paper', attachmentIds: []});
  assert.ok('Err' in result); assert.ok(isJsonObject(result.Err));
  assert.equal(result.Err.code, 'synthetic_bootstrap_failure'); assert.equal(result.Err.packageKey, f.key);
  assert.equal(result.Err.instanceId, 'instance'); assert.equal(result.Err.requestId, 'request');
  assert.equal(result.Err.paperContextOperation, 'prepare');
});

test('context catalog projects only safe fixed-resource diagnostics and propagates foreign failures', async t => {
  const f = await resourceFixture(t), resources = await ContextCatalogResources.load(f.catalog, {packageKey: f.key, manifest: {id: 'source_fixture'}});
  await assert.rejects(resources.searchPapers(f.db, 'synthetic'), cause => {
    assert.ok(cause instanceof ContextCatalogReadError); assert.ok(cause.original);
    const value = cause.original.toJSON(); assert.equal(value.phase, 'read'); assert.equal(value.packageKey, f.key);
    assert.equal(value.resourceId, 'literature.context-catalog.papers');
    assert.ok(!('originalSqlFailure' in value)); assert.ok(!('cause' in value));
    assert.ok(!JSON.stringify(value).includes('select ')); return true;
  });
  const foreign = Symbol('foreign'); t.mock.method(f.catalog, 'resource', async () => {throw foreign;});
  await assert.rejects(ContextCatalogResources.load(f.catalog, {packageKey: f.key, manifest: {id: 'source_fixture'}}), cause => cause === foreign);
});

test('writing application schema retains its original field dictionary and empty checkpoint defaults', () => {
  const id = '10000000-0000-4000-8000-000000000001';
  const request: Request = {action: 'prepareRollback', scope: {conversationId: id, manuscriptId: id, proposalId: id, operationId: id}, buffers: [], checkpointVersions: []};
  assert.deepEqual(RequestSerde.decode(RequestSerde.encode(request)), request);
  const {checkpointVersions: _checkpoints, ...withoutCheckpoints} = request;
  assert.deepEqual(RequestSerde.decode(Buffer.from(JSON.stringify(withoutCheckpoints))), request);
});
