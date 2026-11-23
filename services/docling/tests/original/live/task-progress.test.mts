/** Original ignored real-inference case, including separate 20s cancel deadline. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {timeout} from '../deadline.mts';
import {lease, pdf, responseJson, startDaemon, unsigned} from './fixture.mts';

const liveTaskProgress = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_MODEL_DIRECTORY !== undefined
  && process.env.RESEARCH_ASSISTANT_DOCLING_TEST_BINARY !== undefined;
test('actual_page_progress_and_owned_cancellation_keep_the_daemon_reusable', {
  skip: liveTaskProgress ? false : 'requires installed FP32 models and loopback access; generates its own PDF',
}, async t => {
  const daemon = await startDaemon({idleMs: 120_000, readinessMs: 180_000, fallbackPort: 0, checkChildExit: true});
  t.after(() => daemon.close());
  const connection = await lease(daemon.record, daemon.token, 'synthetic-task-test'); t.after(() => connection.close());
  const id = randomUUID(), url = `${daemon.base}/local-service/v1/conversions/${id}`;
  const request = (path: string, init: RequestInit = {}) => fetch(`${daemon.base}${path}`, {
    ...init, headers: {...connection.headers, ...init.headers}, signal: AbortSignal.timeout(60_000),
  });
  const conversion = request('/v1/convert/source', {method: 'POST',
    headers: {'X-Docling-Request-Id': id, 'Content-Type': 'application/json'},
    body: encodeJsonValue({sources: [{kind: 'file', base64_string: pdf(20).toString('base64')}]}),
  });
  let done = 0n;
  const deadline = performance.now() + 20_000;
  for (;;) {
    assert.ok(performance.now() < deadline, 'no actual page progress');
    const response = await request(`/local-service/v1/conversions/${id}`);
    if (response.ok) {
      const progress = await responseJson(response), next = unsigned(progress.completedPages);
      assert.ok(next >= done); done = next;
      if (done > 0n) {assert.equal(progress.totalPages, 20n); break;}
    }
    await delay(25);
  }
  assert.ok((await fetch(url, {method: 'DELETE', headers: connection.headers, signal: AbortSignal.timeout(60_000)})).ok);
  const response = await timeout(20_000, conversion);
  assert.equal(response.status, 410);
  const status = await responseJson(await request('/local-service/v1/status'));
  assert.equal(status.state, 'ready'); assert.equal(status.activeRequestCount, 0n);
  const reused = await request('/v1/convert/source', {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: encodeJsonValue({sources: [{kind: 'file', base64_string: pdf(1).toString('base64')}]}),
  });
  assert.ok(reused.ok);
  console.log(`generated PDF: observed ${done}/20 pages, cancelled, daemon reused successfully`);
  await connection.close();
});
