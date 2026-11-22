import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { lease, number, object, pdf, startDaemon } from './live-fixture.mts';

const liveTaskProgress = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_MODEL_DIRECTORY !== undefined
  && process.env.RESEARCH_ASSISTANT_DOCLING_TEST_BINARY !== undefined;
test('actual page progress and owned cancellation keep daemon reusable', { skip: liveTaskProgress ? false : 'requires installed FP32 models and loopback access; generates its own PDF' }, async t => {
  const daemon = await startDaemon(120_000, 60_000); t.after(() => daemon.close()); const connection = await lease(daemon.record, daemon.token, 'synthetic-task-test'); t.after(() => connection.close());
  const id = randomUUID(), url = `${daemon.base}/local-service/v1/conversions/${id}`;
  const convert = (pages: number, requestId?: string) => fetch(`${daemon.base}/v1/convert/source`, { method: 'POST', headers: { ...connection.headers, 'Content-Type': 'application/json', ...(requestId ? { 'X-Docling-Request-Id': requestId } : {}) },
    body: JSON.stringify({ sources: [{ kind: 'file', base64_string: pdf(pages).toString('base64') }] }), signal: AbortSignal.timeout(60_000) });
  const conversion = convert(20, id); let done = 0; const deadline = performance.now() + 20_000;
  for (;;) {
    assert.ok(performance.now() < deadline, 'no actual page progress'); const response = await fetch(url, { headers: connection.headers });
    if (response.ok) { const progress = object(await response.json()), next = number(progress.completedPages); assert.ok(next >= done); done = next; if (done > 0) { assert.equal(progress.totalPages, 20); break; } }
    await delay(25);
  }
  assert.ok((await fetch(url, { method: 'DELETE', headers: connection.headers })).ok); assert.equal((await conversion).status, 410);
  const status = object(await (await fetch(`${daemon.base}/local-service/v1/status`, { headers: connection.headers })).json()); assert.equal(status.state, 'ready'); assert.equal(status.activeRequestCount, 0);
  assert.ok((await convert(1)).ok); await connection.close();
});
