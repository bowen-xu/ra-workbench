import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {PDFDocument} from 'pdf-lib';
import {DoclingInference} from '../services/docling/src/model-inference.mts';
import {modelIdentity, readManifest} from '../services/docling/src/model-resources.mts';
import {LocalPdfium} from '../services/docling/src/pdfium-source.mts';
import {observePage} from '../services/docling/src/vertical-slice.mts';

const root = fileURLToPath(new URL('../', import.meta.url));
const fixtures = path.join(root, 'tests/fixtures/docling');
const pageCount = Number.parseInt(process.env.RA_DOCLING_PAGE_COUNT ?? '10', 10);
if (!Number.isSafeInteger(pageCount) || pageCount < 5 || pageCount > 100 || pageCount % 5 !== 0) throw new Error('DOCLING_PERFORMANCE_PAGE_COUNT_INVALID');
const source = await readFile(path.join(fixtures, 'difficult-owned.pdf'));
const sourcePdf = await PDFDocument.load(source, {updateMetadata: false});
const document = await PDFDocument.create();
const pages = await document.copyPages(sourcePdf, Array.from({length: pageCount}, (_, index) => index % 5));
for (const page of pages) document.addPage(page);
const input = await document.save({useObjectStreams: false});
const manifest = await readManifest(path.join(fixtures, 'legacy-model-manifest.json'));
const identity = modelIdentity(manifest);
const modelDirectory = process.env.DOCLING_SPIKE_MODEL_DIRECTORY ?? path.join(homedir(), '.research-assistant/services/docling-rs-v2/models', identity.split(':').at(-1)!);
const started = performance.now();
const engine = await DoclingInference.open(modelDirectory, manifest);
const loadedMs = performance.now() - started;
let pdf: LocalPdfium | undefined;
const pagesResult: {page: number; elapsedMs: number; lines: number; tables: number; formulas: number}[] = [];
try {
  pdf = await LocalPdfium.open(input);
  assert.equal(pdf.pageCount, pageCount);
  for (let index = 0; index < pdf.pageCount; index++) {
    const page = pdf.page(index), pageStarted = performance.now(), observation = await observePage(engine, page);
    assert.ok(observation.lines.length > 0 && observation.tables.length > 0);
    pagesResult.push({page: index + 1, elapsedMs: performance.now() - pageStarted, lines: observation.lines.length,
      tables: observation.tables.length, formulas: observation.formulas.length});
  }
} finally {
  pdf?.close(); await engine.close();
}
const values = pagesResult.map(page => page.elapsedMs).sort((left, right) => left - right);
const percentile = (value: number) => values[Math.max(0, Math.ceil(values.length * value) - 1)]!;
const result = {schemaVersion: 1, status: 'passed', date: new Date().toISOString(), pageCount,
  sourceFixtureSha256: createHash('sha256').update(source).digest('hex'), inputSha256: createHash('sha256').update(input).digest('hex'),
  modelIdentity: identity, precision: 'fp32', executionProvider: 'cpu', modelFilesVerified: manifest.files.length,
  loadedMs, elapsedMs: performance.now() - started, pageSummary: {count: values.length, minMs: values[0],
    p50Ms: percentile(0.5), p95Ms: percentile(0.95), maxMs: values.at(-1)}, pages: pagesResult,
  node: process.version, platform: process.platform, arch: process.arch};
const output = path.join(root, '.tmp/stages-1-2/typescript-docling-performance.json');
await mkdir(path.dirname(output), {recursive: true}); await writeFile(output, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result));
