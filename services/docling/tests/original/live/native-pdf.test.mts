/** Original ignored full FP32/PDF/shared-lease scenario, no private data fixtures. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile, stat, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {SOURCE_ENGINE_VERSION} from '../../../src/model-resources.mts';
import {encodeJsonValue, encodePrettyJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {array, directRequest, lease, object, responseJson, startDaemon, unsigned} from './fixture.mts';

test('native_pdf_json_and_shared_leases_with_real_fp32_models', {
  skip: 'requires verified FP32 resources, explicit public PDF fixtures and loopback access',
}, async t => {
  const fixtures = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_FIXTURES;
  const report = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_REPORT; assert.ok(fixtures); assert.ok(report);
  const daemon = await startDaemon({idleMs: 1000, readinessMs: 90_000, fallbackPort: 1, checkChildExit: true});
  t.after(() => daemon.close());
  const request = (path: string, init: Parameters<typeof directRequest>[1] = {}) => directRequest(`${daemon.base}${path}`, init);
  assert.equal((await request('/local-service/v1/status')).status, 401);
  const connections = [];
  for (const id of ['client-a', 'client-b']) {
    const connection = await lease(daemon.record, daemon.token, id); connections.push(connection); t.after(() => connection.close());
  }
  const status = () => request('/local-service/v1/status', {headers: {'X-Api-Key': daemon.token}}).then(responseJson);
  assert.equal((await status()).activeClientCount, 2n);
  const heartbeats = connections.map(connection => connection.startHeartbeats());
  const first = connections[0]; assert.ok(first);
  const reports: JsonValue[] = [];
  for (const name of ['ocr_test.pdf', 'multi_page.pdf', 'scan-cjk.pdf']) {
    const bytes = await readFile(join(fixtures, name)), started = performance.now();
    const response = await request('/v1/convert/source', {method: 'POST', headers: {...first.headers, 'Content-Type': 'application/json'},
      body: encodeJsonValue({sources: [{kind: 'file', filename: name, base64_string: bytes.toString('base64')}], options: {from_formats: ['pdf'], to_formats: ['json']}}),
    });
    assert.ok(response.ok, `conversion failed: ${name}`);
    const value = await responseJson(response), runtime = object(value.runtime);
    assert.equal(runtime.precision, 'fp32'); assert.equal(runtime.engineVersion, SOURCE_ENGINE_VERSION);
    const document = object(object(value.document).json_content), texts = array(document.texts);
    assert.ok(texts.length > 0, `empty text: ${name}`); let regions = 0;
    for (const itemValue of texts) {
      const item = object(itemValue);
      assert.ok(typeof item.self_ref === 'string' && item.self_ref.startsWith('#/texts/'));
      for (const position of array(item.prov)) {
        const provenance = object(position);
        assert.ok(unsigned(provenance.page_no) > 0n);
        const left = object(provenance.bbox).l;
        assert.ok(typeof left === 'number' || typeof left === 'bigint');
        assert.equal(array(provenance.charspan).length, 2); regions++;
      }
    }
    assert.ok(regions > 0);
    const tableCells = Array.isArray(document.tables) ? document.tables.flatMap(table => {
      const cells = object(object(table).data).table_cells;
      return Array.isArray(cells) ? cells.flatMap(cell => typeof object(cell).text === 'string' ? [text(object(cell).text)] : []) : [];
    }) : [];
    const joined = [...texts.flatMap(item => typeof object(item).text === 'string' ? [text(object(item).text)] : []), ...tableCells].join(' ');
    if (name === 'scan-cjk.pdf') {
      for (const expected of ['中文', '研究结果', 'Control', 'Treatment', '12', '24']) assert.ok(joined.includes(expected), `OCR missing ${expected}`);
      assert.ok(tableCells.length >= 6, 'scan table not reconstructed');
    }
    await writeFile(join(dirname(report), `${name}.native.json`), encodePrettyJsonValue(value));
    reports.push({fixture: name, seconds: (performance.now() - started) / 1000, textItems: BigInt(texts.length), provenanceRegions: BigInt(regions), tableCells: BigInt(tableCells.length), precision: 'fp32'});
  }
  const firstHeartbeat = heartbeats.shift(); assert.ok(firstHeartbeat); await firstHeartbeat.stop();
  assert.equal((await status()).activeClientCount, 1n);
  const lastHeartbeat = heartbeats.shift(); assert.ok(lastHeartbeat); await lastHeartbeat.stop();
  const deadline = performance.now() + 10_000;
  while (daemon.child.exitCode === null && daemon.child.signalCode === null) {assert.ok(performance.now() < deadline, 'daemon did not idle-exit'); await delay(100);}
  await assert.rejects(stat(daemon.registry), {code: 'ENOENT'});
  await assert.rejects(stat(daemon.tokenFile), {code: 'ENOENT'});
  await writeFile(report, encodePrettyJsonValue({sharedClients: 2n, idleExit: true, fixtures: reports}));
});
