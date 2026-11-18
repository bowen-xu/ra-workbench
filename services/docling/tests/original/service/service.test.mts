/** Complete six original daemon src/tests.rs scenarios. Source-first, not run. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setImmediate as yieldNow} from 'node:timers/promises';
import {serviceSnapshot} from '../../../src/service.mts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {app, auth, responseBody, state} from './fixture.mts';
import {timeout} from '../deadline.mts';

test('manual_shutdown_authenticates_cancels_all_owners_and_rejects_late_admission', async t => {
  const current = await state(); t.after(() => current.pipeline.close());
  const first = current.lifecycle.tasks.register('first', 'client-a');
  const second = current.lifecycle.tasks.register('second', 'client-b');
  // Preserve the original Mutex guard access as an explicit API gate. The
  // current Lifecycle has no public lock; do not create a shadow counter or
  // substitute another admission sequence for the original setup.
  current.lifecycle.lock().requests = 2;
  const server = await app(current); t.after(() => server.close());
  const request = (authorized: boolean) => fetch(`${server.url}/local-service/v1/shutdown`, {
    method: 'POST', headers: authorized ? auth() : {},
  });
  assert.equal((await request(false)).status, 401);
  assert.equal(current.lifecycle.control.stopping(), false);
  const response = await request(true); assert.equal(response.status, 202);
  const body = await responseBody(response);
  assert.equal(body.operationId, current.lifecycle.control.operationId());
  assert.equal(current.lifecycle.lock().draining, true);
  assert.equal(first.controller.signal.aborted, true);
  assert.equal(second.controller.signal.aborted, true);
  assert.equal(serviceSnapshot(current).state, 'draining');
  const repeated = await request(true);
  assert.equal((await responseBody(repeated)).operationId, body.operationId);
  const late = await fetch(`${server.url}/v1/convert/source`, {
    method: 'POST', headers: {...auth(), 'Content-Type': 'application/json'}, body: '{}',
  });
  assert.equal(late.status, 409);
});

test('model_cleanup_shutdown_requires_authentication_and_no_clients_or_requests', async t => {
  const current = await state(); t.after(() => current.pipeline.close());
  const server = await app(current); t.after(() => server.close());
  const request = (authorized: boolean) => fetch(`${server.url}/local-service/v1/shutdown-idle`, {
    method: 'POST', headers: authorized ? auth() : {},
  });
  assert.equal((await request(false)).status, 401);
  current.lifecycle.lock().requests = 1;
  assert.equal((await request(true)).status, 409);
  current.lifecycle.lock().requests = 0;
  current.lifecycle.lock().leases.set('other', {client: 'other', seen: performance.now()});
  assert.equal((await request(true)).status, 409);
  assert.equal(current.lifecycle.lock().draining, false);
  current.lifecycle.lock().leases.clear();
  assert.equal((await request(true)).status, 200);
  assert.equal(current.lifecycle.lock().draining, true);
});

test('status_and_conversion_require_authentication_and_live_lease', async t => {
  const current = await state(); t.after(() => current.pipeline.close());
  const server = await app(current); t.after(() => server.close());
  assert.equal((await fetch(`${server.url}/local-service/v1/status`)).status, 401);
  assert.equal((await fetch(`${server.url}/local-service/v1/status`, {headers: auth()})).status, 200);
  const response = await fetch(`${server.url}/v1/convert/source`, {
    method: 'POST', headers: {...auth(), 'Content-Type': 'application/json'}, body: '{}',
  });
  assert.equal(response.status, 409);
  assert.equal(current.lifecycle.lock().requests, 0);
});

test('heartbeat_expiry_removes_only_stale_leases_and_keeps_active_work', async t => {
  const current = await state(); t.after(() => current.pipeline.close());
  const life = current.lifecycle.lock();
  life.requests = 1;
  life.leases.set('old', {client: 'old-client', seen: performance.now() - 31_000});
  life.leases.set('live', {client: 'live-client', seen: performance.now()});
  const snapshot = serviceSnapshot(current);
  assert.equal(snapshot.activeClientCount, 1n);
  assert.equal(snapshot.activeRequestCount, 1n);
});

test('queued_conversion_cancels_without_waiting_for_the_inference_slot', async t => {
  const current = await state(); t.after(() => current.pipeline.close());
  current.lifecycle.lock().leases.set('lease-a', {client: 'fixture', seen: performance.now()});
  // Exactly the original idle real Pipeline plus externally held one-slot
  // semaphore. A synthetic busy conversion would bypass this original test.
  const busy = await current.inference.acquire(new AbortController().signal);
  try {
    const server = await app(current); t.after(() => server.close());
    const id = randomUUID();
    const conversion = fetch(`${server.url}/v1/convert/source`, {method: 'POST',
      headers: {...auth('lease-a', id), 'Content-Type': 'application/json'},
      body: encodeJsonValue({sources: [{kind: 'file', base64_string: 'JVBERi1maXh0dXJl'}]}),
    });
    while (current.lifecycle.lock().requests === 0) await yieldNow();
    const cancel = await fetch(`${server.url}/local-service/v1/conversions/${id}`, {
      method: 'DELETE', headers: auth('lease-a'),
    });
    assert.equal(cancel.status, 200);
    const response = await timeout(1000, conversion);
    assert.equal(response.status, 410);
    assert.equal(current.lifecycle.lock().requests, 0);
  } finally {busy();}
});

test('conversion_control_requires_authentication_and_the_owning_live_lease', async t => {
  const current = await state(); t.after(() => current.pipeline.close());
  for (const id of ['lease-a', 'lease-b']) current.lifecycle.lock().leases.set(id, {client: id, seen: performance.now()});
  const id = randomUUID();
  const task = current.lifecycle.tasks.register(id, 'lease-a');
  const server = await app(current); t.after(() => server.close());
  const request = (token: string, lease: string) => fetch(`${server.url}/local-service/v1/conversions/${id}`, {
    method: 'DELETE', headers: {'X-Api-Key': token, 'X-Docling-Lease-Id': lease},
  });
  assert.equal((await request('wrong', 'lease-a')).status, 401);
  assert.equal((await request('fixture-token', 'lease-b')).status, 404);
  assert.equal(task.controller.signal.aborted, false);
  assert.equal((await request('fixture-token', 'lease-a')).status, 200);
  assert.equal(task.controller.signal.aborted, true);
});
