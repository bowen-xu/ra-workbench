import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { SOURCE_ENGINE_VERSION } from '../model-resources.mts';
import { array, lease, number, object, startDaemon, string } from './live-fixture.mts';

const liveNativePdf = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_MODEL_DIRECTORY !== undefined
  && process.env.RESEARCH_ASSISTANT_DOCLING_TEST_BINARY !== undefined
  && process.env.RESEARCH_ASSISTANT_DOCLING_TEST_FIXTURES !== undefined
  && process.env.RESEARCH_ASSISTANT_DOCLING_TEST_REPORT !== undefined;
test('native PDF JSON and shared leases with real FP32 models', { skip: liveNativePdf ? false : 'requires verified FP32 resources, explicit public PDF fixtures and loopback access' }, async t => {
  const fixtures = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_FIXTURES, report = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_REPORT; assert.ok(fixtures); assert.ok(report);
  const daemon = await startDaemon(1000); t.after(() => daemon.close());
  assert.equal((await fetch(`${daemon.base}/local-service/v1/status`)).status, 401);
  const first = await lease(daemon.record, daemon.token, 'client-a'), second = await lease(daemon.record, daemon.token, 'client-b');
  t.after(async () => { await first.close(); await second.close(); });
  const status = async () => object(await (await fetch(`${daemon.base}/local-service/v1/status`, { headers: { 'X-Api-Key': daemon.token } })).json());
  assert.equal((await status()).activeClientCount, 2); const reports = [];
  for (const name of ['ocr_test.pdf', 'multi_page.pdf', 'scan-cjk.pdf']) {
    const bytes = await readFile(join(fixtures, name)), started = performance.now();
    const response = await fetch(`${daemon.base}/v1/convert/source`, { method: 'POST', headers: { ...first.headers, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(180_000),
      body: JSON.stringify({ sources: [{ kind: 'file', filename: name, base64_string: bytes.toString('base64') }], options: { from_formats: ['pdf'], to_formats: ['json'] } }) });
    assert.ok(response.ok, `conversion failed: ${name}`); const value = object(await response.json()), runtime = object(value.runtime);
    assert.equal(runtime.precision, 'fp32'); assert.equal(runtime.engineVersion, SOURCE_ENGINE_VERSION);
    const doc = object(object(value.document).json_content), texts = array(doc.texts); assert.ok(texts.length > 0, `empty text: ${name}`); let regions = 0;
    for (const entry of texts) {
      const item = object(entry); assert.ok(string(item.self_ref).startsWith('#/texts/'));
      for (const position of array(item.prov)) {
        const prov = object(position); assert.ok(number(prov.page_no) > 0); assert.equal(typeof object(prov.bbox).l, 'number'); assert.equal(array(prov.charspan).length, 2); regions++;
      }
    }
    assert.ok(regions > 0);
    const cells = Array.isArray(doc.tables) ? doc.tables.flatMap(table => { const value = object(object(table).data).table_cells; return Array.isArray(value) ? value.map(cell => object(cell).text).filter((value): value is string => typeof value === 'string') : []; }) : [];
    const text = [...texts.map(item => object(item).text).filter((value): value is string => typeof value === 'string'), ...cells].join(' ');
    if (name === 'scan-cjk.pdf') { for (const expected of ['中文', '研究结果', 'Control', 'Treatment', '12', '24']) assert.ok(text.includes(expected), `OCR missing ${expected}`); assert.ok(cells.length >= 6, 'scan table not reconstructed'); }
    await writeFile(join(dirname(report), `${name}.native.json`), JSON.stringify(value, null, 2));
    reports.push({ fixture: name, seconds: (performance.now() - started) / 1000, textItems: texts.length, provenanceRegions: regions, tableCells: cells.length, precision: 'fp32' });
  }
  await first.close(); assert.equal((await status()).activeClientCount, 1); await second.close(); const deadline = performance.now() + 10_000;
  while (daemon.child.exitCode === null && daemon.child.signalCode === null) { assert.ok(performance.now() < deadline, 'daemon did not idle-exit'); await delay(100); }
  await assert.rejects(stat(daemon.registry), { code: 'ENOENT' }); await assert.rejects(stat(daemon.tokenFile), { code: 'ENOENT' });
  await writeFile(report, JSON.stringify({ sharedClients: 2, idleExit: true, fixtures: reports }, null, 2));
});
