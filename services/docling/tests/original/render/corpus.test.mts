// Complete original render/mod.rs corpus/shim tests and helpers (MIT © 2026 Artem Kustikov).
import assert from 'node:assert/strict'; import {test} from 'node:test';
import fs from 'node:fs'; import path from 'node:path'; import {fileURLToPath} from 'node:url';
import {Renderer, pixelsForExtent} from '../../../src/engine/render.mts';
import {PdfMeta} from '../../../src/engine/pdf-meta.mts';
import {plugin, Doc} from '../../../src/engine/dparse-render.mts';
import type {RgbImage} from '../../../src/engine/image-preprocessing.mts';
// Same original daemon-root relative corpus layout, owned by this isolated test fixture root.
// Exact original PDF corpus bytes are absent from the archive; no stand-ins are generated.
function root(): string {return fileURLToPath(new URL('./fixtures/corpus/', import.meta.url));}
function corpusDirs(): readonly string[] {return process.env['DOCLING_RS_SHIM_CORPUS'] === 'pdf' ? ['tests/data/pdf/sources'] : ['tests/data/pdf/sources', 'tests/data/scanned/sources', 'tests/data/latex/sources', 'tests/data/odf/sources'];}
function collectPdfs(directory: string, output: string[]): void {let entries: string[]; try {entries = fs.readdirSync(directory);} catch {return;} for (const entry of entries) {const filename = path.join(directory, entry); let isDirectory = false; try {isDirectory = fs.statSync(filename).isDirectory();} catch {} if (isDirectory) collectPdfs(filename, output); else if (path.extname(filename) === '.pdf') output.push(filename);}}
function meanAbsDiff(a: RgbImage, b: RgbImage): number {if (a.width !== b.width || a.height !== b.height) return 255; let sum = 0n; for (let i = 0; i < Math.min(a.data.length, b.data.length); i++) {const x = a.data[i], y = b.data[i]; assert.ok(x !== undefined && y !== undefined); sum += BigInt(Math.abs(x - y));} return Number(sum) / Math.max(a.data.length, 1);}
const sort = (files: string[]): void => {files.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));};
test('renders_the_corpus', async () => {
  const files: string[] = []; for (const directory of corpusDirs()) collectPdfs(path.join(root(), directory), files); sort(files); assert.ok(files.length !== 0);
  for (const filename of files) {const bytes = fs.readFileSync(filename), meta = await PdfMeta.open(bytes); if (meta === null) continue; const renderer = Renderer.new(meta);
    for (let i = 0; i < Math.min(meta.pageCount(), 3); i++) {const geometry = meta.geometry(i); assert.ok(geometry !== null); const image = renderer.renderScaled(i, 1); assert.ok(image !== null, `${filename}: page ${i + 1} declined`); assert.equal(image.width, pixelsForExtent(geometry.width), filename); assert.equal(image.height, pixelsForExtent(geometry.height), filename); let dark = 0; for (let offset = 0; offset < image.data.length; offset += 3) if (image.data[offset] < 200) dark++; assert.ok(dark > 0, `${filename} p${i + 1}: blank render`);}
  }
});
test('against_the_docling_parse_shim', async () => {
  if (process.env['DOCLING_PARSE_RENDER_LIB'] === undefined) {const lib = path.join(root(), '.docling-parse/lib'); let directory = false; try {directory = fs.statSync(lib).isDirectory();} catch {} if (directory) process.env['DOCLING_PARSE_RENDER_LIB'] = lib;}
  process.env['DOCLING_RS_RENDERER'] = 'docling-parse'; const loaded = plugin();
  if (loaded === null) {console.error('docling-parse shim not installed — skipping the renderer comparison'); return;} // Original optional-shim branch.
  const files: string[] = []; for (const directory of corpusDirs()) collectPdfs(path.join(root(), directory), files); sort(files); console.error(`renderer vs shim: ${files.length} PDFs`);
  let worst = 0, totalMad = 0, count = 0n;
  for (const filename of files) {const bytes = fs.readFileSync(filename), meta = await PdfMeta.open(bytes); if (meta === null) {console.error(`${filename}: object model unreadable, skipped`); continue;} const renderer = Renderer.new(meta), dp = Doc.openIfEnabled(bytes, null); if (dp === null) {console.error(`${filename}: the shim declined the file, skipped`); continue;}
    for (let i = 0; i < meta.pageCount(); i++) {for (const scale of [1, 2]) {let want: RgbImage; try {want = dp.render(i, scale, 1);} catch {continue;} const got = renderer.render(i, want.width, want.height); if (got === null) continue; const mad = meanAbsDiff(got, want); worst = Math.max(worst, mad); totalMad += mad; count++; console.error(`${path.basename(filename)} p${i + 1} @${scale}: mean |Δ| = ${mad.toFixed(2)}`);} dp.releasePage(i);}
  }
  if (count > 0n) console.error(`renderer vs shim: ${count} renders, mean |Δ| ${(totalMad / Number(count)).toFixed(2)}, worst ${worst.toFixed(2)}`);
  assert.ok(worst < 10, `a render diverged from the shim (mean |Δ| ${worst.toFixed(1)})`); if (count > 0n) assert.ok(totalMad / Number(count) < 2, 'the corpus drifted from the shim');
});
