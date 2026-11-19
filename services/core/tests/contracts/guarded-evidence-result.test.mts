import assert from 'node:assert/strict';
import {test} from 'node:test';
import {CAPABILITY_ID, WorkflowDecisionV1Serde, WorkflowInputV1Serde} from '@research-assistant/workbench-backend-sdk/analysis-workflow/wire';
import {encodePayload, decodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import type {AiEvidenceBundle} from '@research-assistant/workbench-backend-sdk/candidate-review/contracts';
import {AiError} from '../../src/ai/error.mts';
import {CaptureError} from '../../src/runtime-plugins/literature-trace/service/analysis-workflow/overview/capture.mts';
import {EvidencePolicy, persistTaskEvidenceOwned} from '../../src/runtime-plugins/literature-trace/service/analysis-workflow/overview/pages.mts';
import {fixture, rejected} from './import-service-execution-fixture.mts';

test('guarded page evidence forwards only the original Need input after releasing SQL', async t => {
  const f = await fixture(t, [CAPABILITY_ID]), need = {kind: 'pageAttachment', attachment: null} as const;
  const bundle: AiEvidenceBundle = {id: 'bundle', runId: 'run', scopeHash: 'synthetic', retrievalConfigVersion: 'fixture', validationStatus: 'fixture', items: [], createdAt: 'synthetic'};
  let captures = 0;
  t.mock.method(EvidencePolicy.prototype, 'capture', async () => {captures++; if (captures === 1) throw new CaptureError('Need', need); return bundle;});
  f.respond(async input => {
    assert.equal(input.kind, 'decideAnalysisWorkflow'); if (input.kind !== 'decideAnalysisWorkflow') return assert.fail();
    assert.deepEqual(decodePayload(input.input.cborBase64, WorkflowInputV1Serde), need);
    return {kind: 'analysisWorkflow', outcome: {input: input.input, decisionCborBase64: encodePayload({kind: 'validated', rejection: null}, WorkflowDecisionV1Serde)}};
  });
  assert.equal(await persistTaskEvidenceOwned(f.owner, f.store, f.key, 'run', 'Pages'), bundle);
  assert.equal(captures, 2); assert.equal(f.calls.length, 1); assert.equal(f.held(), 0); assert.equal(f.recoveries(), 0);
});

test('guarded page evidence retains the original AI error rather than treating it as a Need', async t => {
  const f = await fixture(t, [CAPABILITY_ID]), original = new AiError('TemporaryUnavailable');
  t.mock.method(EvidencePolicy.prototype, 'capture', async () => {throw CaptureError.from(original);});
  assert.equal(await rejected(() => persistTaskEvidenceOwned(f.owner, f.store, f.key, 'run', 'Pages')), original);
  assert.equal(f.calls.length, 0); assert.equal(f.held(), 0);
});

for (const detail of [undefined, new AiError('TemporaryUnavailable')]) test(`invalid Need ${detail === undefined ? 'missing' : 'AI-error'} payload preserves its failure before RPC`, async t => {
  const f = await fixture(t, [CAPABILITY_ID]), original = new CaptureError('Need', detail);
  t.mock.method(EvidencePolicy.prototype, 'capture', async () => {throw original;});
  assert.equal(await rejected(() => persistTaskEvidenceOwned(f.owner, f.store, f.key, 'run', 'Pages')), original);
  assert.equal(f.calls.length, 0); assert.equal(f.held(), 0);
});
