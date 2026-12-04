import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {isJsonObject, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Error as PreviewError} from '../../src/runtime-plugins/literature-trace/service/paper-preview/failure.mts';
import {Failure, FailureCause} from '../../src/ai/structured-resource-validation/flow.mts';
import {BoundaryFailure} from '../../src/hbs-storage/boundary.mts';
import {SafeDatabaseError} from '../../src/runtime-plugins/native/safe-database-error.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {LiteratureTraceService} from '../../src/runtime-plugins/literature-trace/service.mts';
import * as sources from '../../src/agent/reading-sources.mts';
import {fixture} from './context-prepare-replay-fixture.mts';

test('reading source entry unwraps the public service result and binds wire failures to the same request', async t => {
  const f = await fixture(t), catalog = new RuntimePluginCatalog(null), service = new LiteratureTraceService(catalog);
  t.after(async () => {await service.shutdown(); await catalog[Symbol.asyncDispose]();});
  const store = f.store.withNativeNoteTrace({service, packageKey: 'a'.repeat(64)});
  const request = {conversationId: 'synthetic-conversation', paperId: 'synthetic-item', turnId: randomUUID()};
  const value: sources.Response = {schemaVersion: 1, ...request, sources: [], retrievalTraceId: null};
  let result: Awaited<ReturnType<LiteratureTraceService['readPaperTurnSources']>> = {Ok: value};
  const read = t.mock.method(service, 'readPaperTurnSources', async () => result);
  assert.equal(await sources.read(store, request), value);
  assert.deepEqual(read.mock.calls[0]?.arguments, [store, 'a'.repeat(64), request]);
  const failure = {code: 'source_unavailable', message: 'safe original cause'};
  result = {Err: failure};
  await assert.rejects(sources.read(store, request), cause => cause === failure);
  assert.deepEqual(failure, {code: 'source_unavailable', message: 'safe original cause', ...request});
});

test('paper preview exports the finite native diagnostic without exposing the owned SQL failure', () => {
  const original = Object.assign(new Error('synthetic private SQL payload'), {errno: 1811});
  const diagnostic = SafeDatabaseError.sql('source-read', original);
  const boundary = new BoundaryFailure(new Failure('conflict' as const, FailureCause.SourceDatabase(diagnostic)), 'read', 'notStarted');
  const error = new PreviewError('Boundary', boundary), wire = error.intoWire();
  assert.equal(error.detail, boundary); assert.ok(isJsonObject(wire));
  assert.equal(wire.paperContextOperation, 'preview'); assert.equal(wire.code, 'conflict');
  assert.ok(isJsonObject(wire.nativeFailure)); assert.equal(wire.nativeFailure.phase, 'read');
  const encoded = new TextDecoder().decode(encodeJsonValue(wire));
  assert.equal(encoded.includes('synthetic private SQL payload'), false);
  assert.equal(encoded.includes('originalSqlFailure'), false);
});
