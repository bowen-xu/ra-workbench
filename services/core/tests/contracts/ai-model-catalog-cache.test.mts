// Run after core runtime build with node --no-experimental-strip-types --test.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ProviderSecret } from '../../src/ai/credential.mts';
import type { LlmProviderModels } from '../../src/ai/model.mts';
import {
  DEFAULT_PROVIDER_MODEL_CATALOG_TTL_MS,
  fetchProviderModelsWithCache,
  fingerprintProviderSecret,
  invalidateProviderModelCatalogCache,
  providerModelCatalogCacheFilePath,
} from '../../src/ai/provider/model-catalog-cache.mts';

function sampleModels(providerId: string, modelId = 'gemini-2.5-pro'): LlmProviderModels {
  return {
    providerId,
    models: [
      {
        id: modelId,
        displayName: modelId,
        description: 'sample',
        isDefault: true,
        defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: ['low', 'medium', 'high'],
        supportsFastMode: false,
        contextWindowTokens: 1_048_576n,
        contextWindowSource: 'provider',
      },
    ],
    catalog: null,
  };
}

async function createCacheDir(t: test.TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ra-model-catalog-cache-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

test('persists non-chatgpt provider models to disk without plaintext secret and respects refresh/TTL/fingerprint', async t => {
  const cacheDir = await createCacheDir(t);
  const secretValue = 'sk-super-secret-plaintext-key-987654';
  const secret = new ProviderSecret(secretValue);
  const provider = {
    providerId: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    protocol: 'gemini-native',
  };

  let nowMs = 1_700_000_000_000;
  let fetchCalls = 0;

  // 1. Cold miss -> fetches and persists to disk.
  const first = await fetchProviderModelsWithCache({
    cacheDir,
    provider,
    credential: secret,
    refresh: false,
    now: () => nowMs,
    fetcher: async () => {
      fetchCalls++;
      return sampleModels('gemini', 'gemini-2.5-pro');
    },
  });
  assert.equal(fetchCalls, 1);
  assert.equal(first.models[0]?.id, 'gemini-2.5-pro');
  assert.equal(first.models[0]?.contextWindowTokens, 1_048_576n);

  // Verify persisted file never contains plaintext secret, only SHA-256 fingerprint.
  const filePath = providerModelCatalogCacheFilePath(cacheDir, 'gemini');
  const rawDisk = await readFile(filePath, 'utf8');
  assert.equal(rawDisk.includes(secretValue), false, 'plaintext API key must never be persisted');
  assert.equal(rawDisk.includes(fingerprintProviderSecret(secret)), true);

  // 2. Subsequent call with refresh=false within TTL hits disk cache with 0 network calls.
  nowMs += 60_000;
  const second = await fetchProviderModelsWithCache({
    cacheDir,
    provider,
    credential: secret,
    refresh: false,
    now: () => nowMs,
    fetcher: async () => {
      fetchCalls++;
      return sampleModels('gemini', 'should-not-be-called');
    },
  });
  assert.equal(fetchCalls, 1);
  assert.deepEqual(second, first);

  // 3. Explicit refresh=true bypasses fresh cache and updates disk.
  const refreshed = await fetchProviderModelsWithCache({
    cacheDir,
    provider,
    credential: secret,
    refresh: true,
    now: () => nowMs,
    fetcher: async () => {
      fetchCalls++;
      return sampleModels('gemini', 'gemini-2.5-flash');
    },
  });
  assert.equal(fetchCalls, 2);
  assert.equal(refreshed.models[0]?.id, 'gemini-2.5-flash');

  // 4. Changing credential invalidates fingerprint match and refetches.
  const rotatedSecret = new ProviderSecret('sk-rotated-different-key');
  const afterKeyChange = await fetchProviderModelsWithCache({
    cacheDir,
    provider,
    credential: rotatedSecret,
    refresh: false,
    now: () => nowMs,
    fetcher: async () => {
      fetchCalls++;
      return sampleModels('gemini', 'gemini-rotated');
    },
  });
  assert.equal(fetchCalls, 3);
  assert.equal(afterKeyChange.models[0]?.id, 'gemini-rotated');

  // 5. Changing baseUrl invalidates cache match and refetches.
  const customBaseUrlProvider = { ...provider, baseUrl: 'https://proxy.example.com/v1beta' };
  const afterUrlChange = await fetchProviderModelsWithCache({
    cacheDir,
    provider: customBaseUrlProvider,
    credential: rotatedSecret,
    refresh: false,
    now: () => nowMs,
    fetcher: async () => {
      fetchCalls++;
      return sampleModels('gemini', 'gemini-proxy');
    },
  });
  assert.equal(fetchCalls, 4);
  assert.equal(afterUrlChange.models[0]?.id, 'gemini-proxy');

  // 6. Advancing time past 6h TTL triggers refetch.
  nowMs += DEFAULT_PROVIDER_MODEL_CATALOG_TTL_MS + 1;
  const afterExpiry = await fetchProviderModelsWithCache({
    cacheDir,
    provider: customBaseUrlProvider,
    credential: rotatedSecret,
    refresh: false,
    now: () => nowMs,
    fetcher: async () => {
      fetchCalls++;
      return sampleModels('gemini', 'gemini-expired-refresh');
    },
  });
  assert.equal(fetchCalls, 5);
  assert.equal(afterExpiry.models[0]?.id, 'gemini-expired-refresh');

  // 7. Explicit invalidation removes disk cache file.
  await invalidateProviderModelCatalogCache('gemini', cacheDir);
  await assert.rejects(() => stat(filePath));
});

test('deduplicates concurrent fetches for the same provider via single-flight', async t => {
  const cacheDir = await createCacheDir(t);
  const secret = new ProviderSecret('sk-deepseek-key');
  const provider = {
    providerId: 'deepseek',
    baseUrl: 'https://api.deepseek.com',
    protocol: 'openai-compatible',
  };

  let fetchCalls = 0;
  let markStarted!: () => void;
  const started = new Promise<void>(resolve => {
    markStarted = resolve;
  });
  let releaseFetch!: () => void;
  const gate = new Promise<void>(resolve => {
    releaseFetch = resolve;
  });

  const pending = Array.from({ length: 5 }, () =>
    fetchProviderModelsWithCache({
      cacheDir,
      provider,
      credential: secret,
      refresh: false,
      fetcher: async () => {
        fetchCalls++;
        markStarted();
        await gate;
        return sampleModels('deepseek', 'deepseek-reasoner');
      },
    }),
  );

  await started;
  assert.equal(fetchCalls, 1);

  releaseFetch();
  const results = await Promise.all(pending);
  assert.equal(fetchCalls, 1);
  for (const result of results) {
    assert.equal(result.models[0]?.id, 'deepseek-reasoner');
  }
});
