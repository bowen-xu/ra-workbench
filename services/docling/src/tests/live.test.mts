import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { SOURCE_ENGINE_VERSION } from '../model-resources.mts';
import { array, lease, number, object, startDaemon, string } from './live-fixture.mts';

const liveNativePdf = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_MODEL_DIRECTORY !== undefined
  && process.env.RESEARCH_ASSISTANT_DOCLING_TEST_BINARY !== undefined
  && process.env.RESEARCH_ASSISTANT_DOCLING_TEST_FIXTURES !== undefined
  && process.env.RESEARCH_ASSISTANT_DOCLING_TEST_REPORT !== undefined;
test('native PDF JSON and shared leases with real FP32 models', { skip: liveNativePdf ? false : 'requires verified FP32 resources, explicit public PDF fixtures and loopback access' }, async t => {
  const fixtures = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_FIXTURES, report = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_REPORT; assert.ok(fixtures); assert.ok(report);
  await mkdir(dirname(report), { recursive: true });
  const daemon = await startDaemon(1000); t.after(() => daemon.close());
  assert.equal((await fetch(`${daemon.base}/local-service/v1/status`)).status, 401);
  const first = await lease(daemon.record, daemon.token, 'client-a'), second = await lease(daemon.record, daemon.token, 'client-b');
  t.after(async () => { await first.close(); await second.close(); });
  const status = async () => object(await (await fetch(`${daemon.base}/local-service/v1/status`, { headers: { 'X-Api-Key': daemon.token } })).json());
  assert.equal((await status()).activeClientCount, 2); const reports = [];
  const projectFixtures = resolve(import.meta.dirname, '../../../../tests/fixtures/docling');
  const cases = [
    { name: 'ocr_test.pdf', directory: fixtures, expected: ['self contained package'] },
    { name: 'multi_page.pdf', directory: fixtures, expected: ['The Evolution of the Word Processor', 'Pre-Digital Era', 'Artificial Intelligence'] },
    { name: 'scanned_chart_table.pdf', directory: fixtures, expected: ['Aquifer system', 'Ogallala', 'Guarani', '420', '380'] },
    { name: 'difficult-owned.pdf', directory: projectFixtures, sha256: '2e88ec43faf57babe901de5b276e8fffda9f07d4bf816cab003808a5f9c1af7c', expected: ['中文研究证据与可追溯来源', '来源坐标保留中文字符范围', 'Model', 'FP32', 'CPU'] },
  ] as const;
  for (const fixture of cases) {
    const { name } = fixture, bytes = await readFile(join(fixture.directory, name)), started = performance.now();
    if ('sha256' in fixture) assert.equal(createHash('sha256').update(bytes).digest('hex'), fixture.sha256, `${name} fixture drifted`);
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
    for (const expected of fixture.expected) assert.ok(text.includes(expected), `${name} missing ${expected}`);
    if (name === 'scanned_chart_table.pdf' || name === 'difficult-owned.pdf') assert.ok(cells.length >= 6, `${name} table not reconstructed`);
    await writeFile(join(dirname(report), `${name}.native.json`), JSON.stringify(value, null, 2));
    reports.push({ fixture: name, seconds: (performance.now() - started) / 1000, textItems: texts.length, provenanceRegions: regions, tableCells: cells.length, precision: 'fp32' });
  }
  await first.close(); assert.equal((await status()).activeClientCount, 1); await second.close(); const deadline = performance.now() + 10_000;
  while (daemon.child.exitCode === null && daemon.child.signalCode === null) { assert.ok(performance.now() < deadline, 'daemon did not idle-exit'); await delay(100); }
  await assert.rejects(stat(daemon.registry), { code: 'ENOENT' }); await assert.rejects(stat(daemon.tokenFile), { code: 'ENOENT' });
  await writeFile(report, JSON.stringify({ sharedClients: 2, idleExit: true, fixtures: reports }, null, 2));
});
