import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import {AiError} from '../../src/ai/error.mts';
import {ResponsesInputKind} from '../../src/agent/model/responses-metadata.mts';
import {ReceiptCounter, bridgeForProfile, nextRequestId, processState, authRequest} from '../original/ai/authenticated-original/fixture.mts';

const model = {providerId: 'openai', modelId: 'synthetic-model', revision: null};

test('original one-shot receipt counter inherits canonical input without retaining provider content', async () => {
  const sink = new ReceiptCounter(), account = randomUUID();
  const input = Object.freeze([{syntheticExactInteger: 9007199254740993n}]);
  const canonical = await sink.prepareCanonicalInput(account, model, input, {
    request_id: randomUUID(), sampling: true, authority_items: 1n, text_compaction: false,
    history: null, items: [], users: [],
  });
  assert.equal(canonical.input, input); assert.equal(canonical.metadata, null);
  assert.equal(await sink.prepareWithAuthority(account, model, input, ResponsesInputKind.TextCompaction), input);
  assert.equal((await sink.prepareWithMetadata(account, model, input, ResponsesInputKind.Sampling)).input, input);
  assert.equal(await sink.prepareTextCompactionInput(account, model, input), input);
  const receipt = {request_id: randomUUID(), credential_scope_id: account, requested_model: model, model,
    normalized_input: input, authority_items: 1n, input, output: [{text: 'synthetic receipt'}]};
  await sink.preserve(receipt); await sink.preserve(receipt);
  assert.equal(sink.count, 2n); assert.deepEqual(Object.keys(sink), ['count']);
});

test('original private authentication request binding rejects thread RPC before process startup', async () => {
  await using bridge = bridgeForProfile('', '');
  assert.equal(nextRequestId(bridge), 1n);
  await assert.rejects(authRequest(bridge, 'thread/start', {}, 1000), error => error instanceof AiError && error.kind === 'InvalidInput');
  assert.equal(nextRequestId(bridge), 1n); assert.equal(bridge.pending.size, 0);
  const state = await processState(bridge);
  assert.equal(state.initialized, false); assert.equal(state.child, null); assert.equal(state.stdin, null);
});

test('original process observation waits for the existing manager process lock', async () => {
  await using bridge = bridgeForProfile('', '');
  let observed = false;
  let state: ReturnType<typeof processState>;
  {await using lock = await bridge.processLock.lock();
    state = processState(bridge).then(value => {observed = true; return value;});
    await tick(); assert.equal(observed, false);
    bridge.process.generation = randomUUID();
  }
  assert.equal((await state).generation, bridge.process.generation);
  assert.equal(observed, true); assert.equal(nextRequestId(bridge), 1n);
});
