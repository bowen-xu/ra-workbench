import assert from 'node:assert/strict';
import {test} from 'node:test';
import {AiError} from '../../src/ai/error.mts';
import {HttpCatalogTransport} from '../../src/ai/codex-model-catalog/transport.mts';
import {CLIENT_VERSION} from '../../src/ai/codex-model-catalog/index.mts';
import {syntheticLease} from '../original/agent/authentication-contracts-original/fixture.mts';
import {models} from '../original/ai/catalog-original/fixture.mts';

test('catalog GET retains the authorized request and disposes revocation waits after success or refusal', async t => {
  for (const status of [200, 401]) {
    const [lease, epoch] = syntheticLease(), original = lease.revoked.bind(lease);
    let revocationSignal: AbortSignal | undefined, settled = false;
    t.mock.method(lease, 'revoked', async (signal?: AbortSignal) => {
      revocationSignal = signal;
      try {return await original(signal);} finally {settled = true;}
    });
    const wire = t.mock.method(globalThis, 'fetch', async (request: unknown) => {
      assert.ok(request instanceof Request);
      assert.equal(request.method, 'GET'); assert.equal(new URL(request.url).searchParams.get('client_version'), CLIENT_VERSION);
      assert.ok(request.headers.has('authorization')); assert.ok(request.headers.has('chatgpt-account-id'));
      return new Response(JSON.stringify({models: models(128000).map(model => model.toJSON())}), {status, headers: {etag: 'synthetic-etag'}});
    });
    try {
      const pending = new HttpCatalogTransport().fetch(lease, null, CLIENT_VERSION);
      if (status === 200) {const [catalog, etag] = await pending; assert.equal(catalog[0]?.slug, 'gpt-fixture'); assert.equal(etag, 'synthetic-etag');}
      else await assert.rejects(pending, cause => cause instanceof AiError && cause.code() === 'authentication');
      assert.equal(wire.mock.callCount(), 1); assert.ok(revocationSignal?.aborted); assert.equal(settled, true);
    } finally {wire.mock.restore(); epoch.close();}
  }
});
