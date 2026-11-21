/** All twelve original codex_model_catalog/tests.rs cases. Source-only transfer. */
import {test} from 'node:test';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CLIENT_VERSION, TTL, bundledSnapshot} from '../../../../src/ai/codex-model-catalog/index.mts';
import {CatalogModel, sharedTruncationPolicy, validate} from '../../../../src/ai/codex-model-catalog/model.mts';
import * as cache from '../../../../src/ai/codex-model-catalog/cache.mts';
import {decodeModels} from '../../../../src/ai/codex-model-catalog/transport.mts';
import {AiError} from '../../../../src/ai/error.mts';
import {encodeJsonValue, decodeJsonValue, isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {first, fixture, fromWire, models, RevokingTransport, wire} from './fixture.mts';

test('truncation_policy_survives_cache_without_rejecting_unknown_catalog_values', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'codex-catalog-original-')); t.after(() => rm(directory, {recursive: true, force: true}));
  const path = join(directory, 'catalog.json'), values = models(272000).map(wire), value = first(values);
  value.truncation_policy = {mode: 'tokens', limit: 10000n, future: true};
  const parsed = fromWire(values); validate(parsed);
  const policy = first(parsed).truncation_policy; assert.ok(policy);
  assert.equal(policy.mode, 'tokens'); assert.equal(policy.limit, 10000n);
  await cache.write(path, {schema_version: 1, client_version: CLIENT_VERSION, fetched_at: 1, etag: null, models: parsed});
  const cached = await cache.read(path); assert.ok(cached);
  assert.deepEqual(first(cached.models).truncation_policy, policy);
  for (const unknown of [{mode: 'future', limit: 10000n}, null, 'unknown']) {
    value.truncation_policy = unknown;
    const parsed = fromWire(values); validate(parsed); assert.equal(first(parsed).truncation_policy, null);
  }
  delete value.truncation_policy;
  assert.equal(first(fromWire(values)).truncation_policy, null);
  const bundled = await bundledSnapshot(), tokens = bundled.model('gpt-5.6-sol')?.truncation_policy;
  assert.ok(tokens); assert.deepEqual([tokens.mode, tokens.limit], ['tokens', 10000n]);
  const bytes = bundled.model('gpt-5.2')?.truncation_policy; assert.ok(bytes);
  assert.deepEqual([bytes.mode, bytes.limit], ['bytes', 10000n]);
  assert.deepEqual(sharedTruncationPolicy(tokens), {kind:'tokens',limit:10000n});
  assert.deepEqual(sharedTruncationPolicy(bytes), {kind:'bytes',limit:10000n});
  assert.equal(sharedTruncationPolicy({mode: 'tokens', limit: -1n}), null);
});

test('discovery_cache_force_refresh_and_execution_share_window_metadata', async t => {
  const f = await fixture(); t.after(() => f.close());
  f.transport.replies.push([models(272000), 'etag-1'], [models(500000), 'etag-2']);
  const firstSnapshot = await f.catalog.load(false);
  assert.equal(first(firstSnapshot.providerModels().models).contextWindowTokens, 258400n);
  assert.equal(firstSnapshot.model('gpt-fixture')?.window(), 272000n);
  assert.equal((await f.catalog.load(false)).status.source, 'cache'); assert.equal(f.transport.calls, 1);
  const refreshed = await f.catalog.load(true);
  assert.equal(first(refreshed.providerModels().models).contextWindowTokens, 475000n);
  assert.equal(firstSnapshot.model('gpt-fixture')?.window(), 272000n, 'captured snapshots remain unchanged');
  assert.deepEqual(f.transport.etags, [null, 'etag-1']);
  assert.deepEqual(first(refreshed.providerModels().models).supportedReasoningEfforts, ['high']);
  assert.equal(first(refreshed.providerModels().models).supportsFastMode, true);
});

test('legacy_cache_refreshes_without_etag_and_survives_offline_failure', async t => {
  const f = await fixture(); t.after(() => f.close()); const lease = await f.auth.acquire();
  const path = join(f.catalog.directory, `${lease.scopeId()}.json`), now = Math.floor(Date.now() / 1000);
  await cache.write(path, {schema_version: 1, client_version: CLIENT_VERSION, fetched_at: now, etag: 'legacy-etag', models: models(272000)});
  const updated = models(500000).map(model => CatalogModel.from({...model.toJSON(), truncation_policy: {mode: 'tokens', limit: 10000}}));
  f.transport.replies.push(new AiError('TemporaryUnavailable'), [updated, 'new-etag']);
  const offline = await f.catalog.load(false);
  assert.equal(offline.status.source, 'cache'); assert.equal(offline.status.stale, true);
  assert.equal(offline.model('gpt-fixture')?.window(), 272000n); assert.equal((await cache.read(path))?.schema_version, 1);
  const refreshed = await f.catalog.load(false);
  assert.equal(refreshed.status.source, 'remote'); assert.equal(refreshed.status.stale, false);
  assert.equal(refreshed.model('gpt-fixture')?.truncation_policy?.limit, 10000n);
  const saved = await cache.read(path); assert.ok(saved);
  assert.equal(saved.schema_version, cache.CURRENT_SCHEMA_VERSION); assert.equal(saved.etag, 'new-etag');
  assert.equal(first(saved.models).truncation_policy?.mode, 'tokens');
  assert.equal((await f.catalog.load(false)).status.source, 'cache');
  assert.deepEqual(f.transport.etags, [null, null]); assert.equal(f.transport.calls, 2);
});

test('transient_failure_uses_same_account_cache_but_authentication_failure_does_not', async t => {
  const f = await fixture(); t.after(() => f.close());
  f.transport.replies.push([models(500000), null], new AiError('Timeout'), new AiError('Provider', 'authentication'), new AiError('Timeout'));
  await f.catalog.load(true); const stale = await f.catalog.load(true);
  assert.equal(stale.status.stale, true); assert.equal(stale.status.source, 'cache'); assert.equal(stale.model('gpt-fixture')?.window(), 500000n);
  await assert.rejects(f.catalog.load(true)); f.auth.account = 'account-b';
  const other = await f.catalog.load(false); assert.equal(other.status.source, 'bundled');
  assert.equal(other.model('gpt-fixture'), null); assert.equal(f.transport.etags.at(-1), null); validate(other.models);
});

test('remote_replacement_removes_retired_models_and_hidden_models_stay_out_of_picker', async t => {
  const f = await fixture(); t.after(() => f.close()); const initial = models(272000);
  initial.push(CatalogModel.from({...first(initial).toJSON(), slug: 'hidden', visibility: 'hide'}));
  const replacement = models(500000).map(model => CatalogModel.from({...model.toJSON(), slug: 'new-model'}));
  f.transport.replies.push([initial, null], [replacement, null]);
  assert.equal((await f.catalog.load(true)).providerModels().models.length, 1);
  const latest = await f.catalog.load(true); assert.equal(latest.model('gpt-fixture'), null);
  assert.equal(first(latest.providerModels().models).id, 'new-model');
});

test('context_override_is_capped_and_does_not_change_persisted_catalog', async t => {
  const f = await fixture(); t.after(() => f.close()); f.transport.replies.push([models(272000), null]);
  await writeFile(f.catalog.overrides, encodeJsonValue({schemaVersion: 1n, models: {'gpt-fixture': {contextWindowTokens: 2000000n, autoCompactTokenLimit: 800000n}}}));
  const snapshot = await f.catalog.load(false);
  assert.equal(snapshot.model('gpt-fixture')?.window(), 1050000n);
  assert.equal(snapshot.model('gpt-fixture')?.auto_compact_token_limit, 800000n);
  await rm(f.catalog.overrides);
  assert.equal((await f.catalog.load(false)).model('gpt-fixture')?.window(), 272000n);
  await writeFile(f.catalog.overrides, 'invalid'); await assert.rejects(f.catalog.load(false));
});

test('malformed_duplicate_or_unsafe_metadata_is_rejected', () => {
  validate([]); const value = first(models(272000)); assert.throws(() => validate([value, value]));
  assert.throws(() => validate([CatalogModel.from({...value.toJSON(), effective_context_window_percent: 0})]));
  assert.throws(() => validate([CatalogModel.from({...value.toJSON(), max_context_window: 1})]));
  const missing = CatalogModel.from({...value.toJSON(), context_window: null});
  assert.equal(missing.window(), null, 'a maximum is not a default window');
  assert.equal(missing.descriptor(false).contextWindowTokens, null);
});

test('adapter_version_and_sanitized_bundle_remain_tied_to_the_reviewed_sidecar', async () => {
  const packageValue = decodeJsonValue(await readFile(join(testRepositoryRoot(), 'apps/desktop/package.json')));
  assert.ok(isJsonObject(packageValue) && isJsonObject(packageValue.devDependencies));
  assert.equal(packageValue.devDependencies['@openai/codex'], CLIENT_VERSION);
  const snapshot = await bundledSnapshot(); validate(snapshot.models);
  const source: JsonValue = {models: [{slug: 'fixture', display_name: 'Fixture', visibility: 'list', context_window: 272000n,
    base_instructions: 'must not be persisted', model_messages: {secret: 'not metadata'}, unknown_field: true}]};
  const parsed = decodeModels(Buffer.from(encodeJsonValue(source))), encoded = Buffer.from(encodeJsonValue(parsed.map(wire)));
  assert.ok(!encoded.includes('base_instructions')); assert.ok(!encoded.includes('model_messages')); assert.ok(!encoded.includes('unknown_field'));
  assert.throws(() => decodeModels(Buffer.from('not json'))); assert.throws(() => decodeModels(Buffer.from('{}')));
  assert.throws(() => decodeModels(Buffer.alloc(cache.MAX_BYTES + 1, ' ')));
});

test('expired_or_incompatible_cache_refreshes_and_logout_invalidates_it', async t => {
  const f = await fixture(); t.after(() => f.close());
  f.transport.replies.push([models(272000), null], [models(500000), null], [models(272000), null]);
  await f.catalog.load(false); const lease = await f.auth.acquire(), path = join(f.catalog.directory, `${lease.scopeId()}.json`);
  const cached = await cache.read(path); assert.ok(cached); cached.fetched_at -= TTL + 1; await cache.write(path, cached);
  assert.equal((await f.catalog.load(false)).status.source, 'remote');
  const incompatible = await cache.read(path); assert.ok(incompatible); incompatible.client_version = 'obsolete'; await cache.write(path, incompatible);
  assert.equal(await cache.read(path), null); await f.catalog.load(false); assert.equal(f.transport.calls, 3); assert.equal(f.transport.etags.at(-1), null);
  await f.catalog.invalidate(); await assert.rejects(stat(f.catalog.directory), {code: 'ENOENT'});
});

test('account_revocation_during_fetch_neither_publishes_nor_persists_metadata', async t => {
  const f = await fixture(); t.after(() => f.close());
  // Original fixture mutates the SAME catalog transport. The current private
  // readonly slot is an explicit source-first access gate, never a second catalog.
  assert.ok(Reflect.set(f.catalog, 'transport', new RevokingTransport(f.auth)));
  await assert.rejects(f.catalog.load(true), error => error instanceof AiError && error.kind === 'Provider' && error.detail === 'authentication');
  await assert.rejects(stat(f.catalog.directory), {code: 'ENOENT'});
});

test('corrupt_and_oversized_cache_cannot_be_used_as_model_authority', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'codex-catalog-original-')); t.after(() => rm(directory, {recursive: true, force: true}));
  const path = join(directory, 'catalog.json'); await writeFile(path, Buffer.from('invalid')); assert.equal(await cache.read(path), null);
  await writeFile(path, Buffer.alloc(cache.MAX_BYTES + 1, ' ')); await assert.rejects(cache.readBounded(path));
});

test('selected_catalog_version_persists_and_never_reuses_other_version_etags', async t => {
  const f = await fixture(); t.after(() => f.close()); f.transport.replies.push([models(272000), 'old-etag'], [models(500000), 'new-etag']);
  await f.catalog.load(false); const versions = await f.catalog.versions(false); versions.availableVersions.push('0.200.0');
  await cache.writeJson(f.catalog.versionSettings, versions);
  const selected = await f.catalog.selectVersion('0.200.0'); assert.equal(selected.runtimeVersion, CLIENT_VERSION);
  assert.equal((await f.catalog.versions(false)).selectedVersion, '0.200.0');
  assert.equal((await f.catalog.load(false)).model('gpt-fixture')?.window(), 500000n);
  assert.deepEqual(f.transport.versions, [CLIENT_VERSION, '0.200.0']); assert.deepEqual(f.transport.etags, [null, null]);
  await assert.rejects(f.catalog.selectVersion('9.9.9')); assert.equal((await f.catalog.versions(false)).selectedVersion, '0.200.0');
});
