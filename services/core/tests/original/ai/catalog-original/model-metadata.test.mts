/** Complete original model_metadata.rs tests, using its exact private producers. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {resolveContextWindow, writeCacheAtomically, readCatalog} from '../../../../src/ai/model-metadata.mts';

test('resolves_exact_provider_model_context', () => {
  const catalog = {openai: {models: {gpt: {limit: {context: 128000n}}}}};
  assert.deepEqual(resolveContextWindow('openai', 'gpt', catalog), {tokens: 128000n, source: 'models_dev'});
});

test('resolves_unique_qwen_date_alias_and_rejects_ambiguity', () => {
  const catalog = {alibaba: {models: {}}, llmgateway: {models: {'qwen3-vl-flash': {limit: {context: 262144n}}}}};
  assert.equal(resolveContextWindow('qwen', 'qwen3-vl-flash-2026-01-22', catalog)?.tokens, 262144n);
  const ambiguous = {alibaba: {models: {'qwen3-vl-flash': {limit: {context: 131072n}}}},
    llmgateway: {models: {'qwen3-vl-flash': {limit: {context: 262144n}}}}};
  assert.equal(resolveContextWindow('qwen', 'qwen3-vl-flash-2026-01-22', ambiguous), null);
});

test('cache_round_trips_atomically_and_rejects_invalid_schema', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'research-assistant-model-cache-test-')); t.after(() => rm(directory, {recursive: true, force: true}));
  const path = join(directory, 'catalog.json');
  const valid = Buffer.from('{"openai":{"models":{"gpt":{"limit":{"context":128000}}}}}');
  await writeCacheAtomically(path, valid);
  assert.equal(resolveContextWindow('openai', 'gpt', await readCatalog(path))?.tokens, 128000n);
  await writeFile(path, Buffer.from('{"openai":{"models":[]}}'));
  await assert.rejects(readCatalog(path));
});
