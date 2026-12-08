/** Negative port replies only: these are not substitutes for the actual package/model tests. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AiError} from '../../src/ai/error.mts';
import {parseWordTransform, wordPrompt} from '../../src/ai/word-model-transform.mts';
import {ModelTransformError, type ModelTransformSource} from '../../src/plugin-data/model-transforms.mts';

const binding = Object.freeze({packageKey: 'a'.repeat(64), pluginId: 'negative-fixture', capability: 'sample.word', name: 'dictionary_explain'});
function selected(reply: JsonValue) {
  const source: ModelTransformSource = {select: () => binding, async run(received, phase, payload, signal) {
    assert.equal(received, binding); assert.equal(phase, 'parse'); assert.deepEqual(payload, {content: 'synthetic model output'});
    assert.equal(signal, undefined); return reply;
  }};
  return {binding, source};
}
const invalid = (cause: unknown) => cause instanceof AiError && cause.code() === 'invalid_response';

test('Core retains old non-empty/codepoint limits even if a declared parser claims the invalid value is parsed', async () => {
  for (const value of [
    {translation: '', explanation: '说明'},
    {translation: '译'.repeat(121), explanation: '说明'},
    {translation: '译义', explanation: '说'.repeat(1001)},
  ]) await assert.rejects(parseWordTransform(selected({kind: 'parsed', value}), 'synthetic model output', false), invalid);
  for (const text of [' ', '答'.repeat(2001)])
    await assert.rejects(parseWordTransform(selected({kind: 'parsed', value: {text}}), 'synthetic model output', true), invalid);
  assert.deepEqual(await parseWordTransform(selected({kind: 'parsed', value: {translation: '译'.repeat(120), explanation: '说'.repeat(1000)}}),
    'synthetic model output', false), {translation: '译'.repeat(120), explanation: '说'.repeat(1000)});
  assert.deepEqual(await parseWordTransform(selected({kind: 'parsed', value: {text: '答'.repeat(2000)}}),
    'synthetic model output', true), {text: '答'.repeat(2000)});
});

test('invalid transform envelope is distinguished from bad model output and identifies the completed-model phase', async () => {
  await assert.rejects(parseWordTransform(selected({kind: 'parsed', value: {translation: '译义', explanation: '说明'}, credentials: 'never a valid result'}),
    'synthetic model output', false), cause => {
    assert.ok(cause instanceof ModelTransformError); assert.equal(cause.code, 'plugin_model_transform_response_invalid');
    assert.equal(cause.details.phase, 'parse'); assert.equal(cause.details.modelCompleted, true); return true;
  });
  await assert.rejects(parseWordTransform(selected({kind: 'rejected', code: 'invalid_response'}), 'synthetic model output', false), invalid);
  const invalidPrompt = {auditText: 'a', systemText: 's', messages: [{role: 'user', text: 'x', images: [{forbidden: true}]}]};
  assert.throws(() => wordPrompt(invalidPrompt, selected(null)), cause => {
    assert.ok(cause instanceof ModelTransformError); assert.equal(cause.details.phase, 'prepare');
    assert.equal(cause.details.modelCompleted, false); return true;
  });
});
