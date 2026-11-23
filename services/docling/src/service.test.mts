import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createDoclingServer, serviceSnapshot } from './service.mts';
import type { ConversionPipeline, ServiceState } from './service.mts';
import { Lifecycle } from './lifecycle.mts';
import { REQUIRED_FILES, SOURCE_ENGINE_COMMIT, SOURCE_ENGINE_VERSION } from './model-resources.mts';

function state(pipeline: ConversionPipeline = { async convert() { throw new Error('fixture inference must not run'); } }, now?: () => number): ServiceState {
  return { token: 'fixture-token', instance: 'fixture-instance', model: { schemaVersion: 1, engineVersion: SOURCE_ENGINE_VERSION,
    engineCommit: SOURCE_ENGINE_COMMIT, precision: 'fp32', version: 'fixture', files: [...REQUIRED_FILES, 'licenses/NOTICE'].map(path => ({ path, sha256: 'a'.repeat(64), sizeBytes: 1 })) },
    lifecycle: new Lifecycle(1_200_000n, undefined, now), pipeline };
}
async function app(state: ServiceState) {
  const running = createDoclingServer(state); await new Promise<void>(resolve => running.server.listen(0, '127.0.0.1', resolve));
  const address = running.server.address(); assert.ok(address && typeof address !== 'string');
  return { ...running, url: `http://127.0.0.1:${address.port}` };
}
function auth(lease?: string, requestId?: string): Record<string, string> {
  return { 'X-Api-Key': 'fixture-token', ...(lease ? { 'X-Docling-Lease-Id': lease } : {}), ...(requestId ? { 'X-Docling-Request-Id': requestId } : {}) };
}
test('manual shutdown authenticates cancels all owners and rejects late admission', async t => {
  const current = state(), first = current.lifecycle.tasks.register('first', 'client-a'), second = current.lifecycle.tasks.register('second', 'client-b');
  const server = await app(current); t.after(() => server.close());
  assert.equal((await fetch(`${server.url}/local-service/v1/shutdown`, { method: 'POST' })).status, 401); assert.equal(current.lifecycle.control.stopping(), false);
  const response = await fetch(`${server.url}/local-service/v1/shutdown`, { method: 'POST', headers: auth() }); assert.equal(response.status, 202);
  const body = await response.json() as { operationId: string }; assert.equal(body.operationId, current.lifecycle.control.operationId());
  assert.equal(first.controller.signal.aborted, true); assert.equal(second.controller.signal.aborted, true); assert.equal(serviceSnapshot(current).state, 'draining');
  const repeated = await fetch(`${server.url}/local-service/v1/shutdown`, { method: 'POST', headers: auth() }); assert.equal((await repeated.json() as { operationId: string }).operationId, body.operationId);
  assert.equal((await fetch(`${server.url}/v1/convert/source`, { method: 'POST', headers: { ...auth(), 'Content-Type': 'application/json' }, body: '{}' })).status, 409);
});
test('model cleanup shutdown requires authentication and no clients or requests', async t => {
  const current = state(), server = await app(current); t.after(() => server.close());
  const request = (authorized: boolean) => fetch(`${server.url}/local-service/v1/shutdown-idle`, { method: 'POST', headers: authorized ? auth() : {} });
  assert.equal((await request(false)).status, 401);
  const lease = current.lifecycle.grant('other'), active = current.lifecycle.admit('request', lease);
  assert.equal((await request(true)).status, 409); active.release(); assert.equal((await request(true)).status, 409); assert.equal(serviceSnapshot(current).state, 'ready');
  current.lifecycle.release(lease); assert.equal((await request(true)).status, 200); assert.equal(serviceSnapshot(current).state, 'draining');
});
test('status and conversion require authentication and live lease', async t => {
  const current = state(), server = await app(current); t.after(() => server.close());
  assert.equal((await fetch(`${server.url}/local-service/v1/status`)).status, 401);
  assert.equal((await fetch(`${server.url}/local-service/v1/status`, { headers: auth() })).status, 200);
  assert.equal((await fetch(`${server.url}/v1/convert/source`, { method: 'POST', headers: { ...auth(), 'Content-Type': 'application/json' }, body: '{}' })).status, 409);
  assert.equal(current.lifecycle.counts().activeRequestCount, 0);
});
test('heartbeat expiry removes only stale leases and keeps active work', () => {
  let now = 0; const current = state(undefined, () => now), old = current.lifecycle.grant('old-client');
  const active = current.lifecycle.admit('request', old); now = 31_000; current.lifecycle.grant('live-client');
  const snapshot = serviceSnapshot(current); assert.equal(snapshot.activeClientCount, 1n); assert.equal(snapshot.activeRequestCount, 1n); active.release();
});
test('queued conversion cancels without waiting for inference slot', async t => {
  let started: (() => void) | undefined, release: (() => void) | undefined;
  const entered = new Promise<void>(resolve => { started = resolve; }), boundary = new Promise<void>(resolve => { release = resolve; });
  const current = state({ async convert() { started?.(); await boundary; return { document: {}, timedOut: false }; } });
  const lease = current.lifecycle.grant('fixture'), server = await app(current); t.after(() => server.close());
  const payload = JSON.stringify({ sources: [{ kind: 'file', base64_string: Buffer.from('%PDF-fixture').toString('base64') }] });
  const convert = (id: string) => fetch(`${server.url}/v1/convert/source`, { method: 'POST', headers: { ...auth(lease, id), 'Content-Type': 'application/json' }, body: payload });
  const busy = convert(randomUUID()); await entered; const id = randomUUID();
  const queued = new Promise<void>(resolve => { const stop = current.lifecycle.control.subscribe(status => { if (status.requests === 2) { stop(); resolve(); } }); });
  const conversion = convert(id); await queued;
  assert.equal((await fetch(`${server.url}/local-service/v1/conversions/${id}`, { method: 'DELETE', headers: auth(lease) })).status, 200);
  assert.equal((await conversion).status, 410); release?.(); assert.equal((await busy).status, 200); assert.equal(current.lifecycle.counts().activeRequestCount, 0);
});
test('large PDF base64 validation does not exhaust the JavaScript stack', async t => {
  let converted = 0;
  const current = state({ async convert(bytes) { converted = bytes.length; return { document: {}, timedOut: false }; } });
  const lease = current.lifecycle.grant('fixture'), server = await app(current); t.after(() => server.close());
  const bytes = Buffer.alloc(6_750_000, 0x78); Buffer.from('%PDF-').copy(bytes);
  const response = await fetch(`${server.url}/v1/convert/source`, { method: 'POST', headers: { ...auth(lease), 'Content-Type': 'application/json' },
    body: JSON.stringify({ sources: [{ kind: 'file', base64_string: bytes.toString('base64') }] }) });
  assert.equal(response.status, 200); assert.equal(converted, bytes.length); assert.equal(current.lifecycle.counts().activeRequestCount, 0);
});
test('conversion control requires authentication and owning live lease', async t => {
  const current = state(), a = current.lifecycle.grant('client-a'), b = current.lifecycle.grant('client-b'), id = randomUUID();
  const task = current.lifecycle.tasks.register(id, a), server = await app(current); t.after(() => server.close());
  const url = `${server.url}/local-service/v1/conversions/${id}`;
  assert.equal((await fetch(url, { method: 'DELETE' })).status, 401);
  assert.equal((await fetch(url, { method: 'DELETE', headers: auth(b) })).status, 404); assert.equal(task.controller.signal.aborted, false);
  assert.equal((await fetch(url, { method: 'DELETE', headers: auth(a) })).status, 200); assert.equal(task.controller.signal.aborted, true);
});
