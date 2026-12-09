import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ContextCatalogResources} from '../../src/runtime-plugins/context-catalog.mts';
import {ContextCatalogReadError} from '../../src/agent/context-catalog.mts';
import {RequestSerde, type Request} from '../../src/agent/writing-application-commands.mts';
import {fixture as resourceFixture} from './duplicate-read-policies-fixture.mts';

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
