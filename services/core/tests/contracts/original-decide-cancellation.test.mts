import test from 'node:test';
import assert from 'node:assert/strict';
import {LiteratureTraceService} from '../../src/runtime-plugins/literature-trace/service.mts';
import {warm, input, inputs, waitForRequest, timeout} from '../original/runtime-plugins/literature-trace/service-original-fixture.mts';
import {exists} from '../original/runtime-plugins/native/package-original-fixture.mts';
import {service_READ as READ, service_READY as READY, service_SHUTDOWN as SHUTDOWN} from '../original/runtime-plugins/literature-trace/foundations-original-resources.mts';
const unix = {skip: process.platform === 'win32'};

test('pre-canceled direct decide does not dispatch or poison the existing healthy host', unix, async t => {
  const fixture = await warm(t, READ + READY + SHUTDOWN), host = fixture.service.host;
  assert.ok(host);
  const identity = host.requestIdentity(), caller = new AbortController(), reason = new Error('synthetic canceled observation');
  caller.abort(reason);
  try {
    await assert.rejects(fixture.service.decide(fixture.key, input(), caller.signal), cause => cause === reason);
    assert.equal(fixture.service.host, host);
    assert.equal(host.isFailed(), false);
    assert.deepEqual(host.requestIdentity(), identity);
    assert.deepEqual(await inputs(fixture.directory), []);
    const actual = await timeout(fixture.service.decide(fixture.key, input()));
    assert.equal(actual.decision.status, 'ready');
  } finally {await timeout(fixture.service.shutdown());}
  assert.equal(await exists(fixture.directory), false);
  assert.equal(await exists(fixture.executable), false);
});

test('a NativeHostError cancellation reason retains the actual poisoned host until explicit shutdown', unix, async t => {
  const fixture = await warm(t, READ + ': > seen-request\nIFS= read -r another\nexit 0'), host = fixture.service.host;
  assert.ok(host);
  const caller = new AbortController(), reason = LiteratureTraceService.error('plugin_host_cancelled', 'synthetic caller cancellation');
  const pending = fixture.service.decide(fixture.key, input(), caller.signal);
  const rejected = assert.rejects(pending, cause => cause === reason);
  try {
    await waitForRequest(pending, fixture.directory);
    caller.abort(reason);
    await timeout(rejected);
    assert.equal(fixture.service.host, host);
    assert.equal(host.isFailed(), true);
    assert.deepEqual(await inputs(fixture.directory), []);
    assert.equal(fixture.service.hostMutex.isIdle(), true);
  } finally {caller.abort(reason); await timeout(rejected); await timeout(fixture.service.shutdown());}
  assert.equal(await exists(fixture.directory), false);
  assert.equal(await exists(fixture.executable), false);
});

test('shutdown wins when direct caller cancellation and application stop are both observed', unix, async t => {
  const fixture = await warm(t, READ + ': > seen-request\nIFS= read -r another\nexit 0'), caller = new AbortController();
  const pending = fixture.service.decide(fixture.key, input(), caller.signal);
  const rejected = assert.rejects(pending, cause => cause instanceof Error && 'code' in cause && cause.code === 'plugin_host_stopping');
  try {
    await waitForRequest(pending, fixture.directory);
    caller.abort(new Error('synthetic canceled observation'));
    await timeout(fixture.service.shutdown());
    await timeout(rejected);
    assert.equal(fixture.service.operationOwnersReleased(), true);
  } finally {caller.abort(); await timeout(fixture.service.shutdown()); await timeout(rejected);}
  assert.equal(await exists(fixture.directory), false);
  assert.equal(await exists(fixture.executable), false);
});
