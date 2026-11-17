import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deflateSync } from "node:zlib";
import fontkit from "@pdf-lib/fontkit";
import { degrees, PDFDocument, StandardFonts } from "pdf-lib";
import { LocalPdfium } from "../../services/docling/src/pdfium-source.mts";
import type { RgbImage } from "../../services/docling/src/image-preprocessing.mts";

const here = dirname(fileURLToPath(import.meta.url));
const fixtureDirectory = resolve(here, "../fixtures/docling");
const archivedFonts = resolve(here, "../../../.archive/pre-typescript-2026-11-17/legacy-workspace/ra-workbench/apps/web/public/resources/note-pdf-fonts");

function chunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type);
  const body = Buffer.concat([typeBytes, data]);
  let crc = 0xffffffff;
  for (const byte of body) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  const length = Buffer.alloc(4);
  const checksum = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, body, checksum]);
}

export function png(image: RgbImage): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(image.width, 0);
  header.writeUInt32BE(image.height, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = Buffer.alloc((image.width * 3 + 1) * image.height);
  for (let y = 0; y < image.height; y++) rows.set(image.data.subarray(y * image.width * 3,
    (y + 1) * image.width * 3), y * (image.width * 3 + 1) + 1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", new Uint8Array())]);
}

/** Generate owned content using the archived OFL-licensed font resources. */
export async function generateFixture(fontDirectory = archivedFonts): Promise<void> {
  const document = await PDFDocument.create();
  document.registerFontkit(fontkit);
  document.setCreationDate(new Date("2026-11-17T00:00:00Z"));
  document.setModificationDate(new Date("2026-11-17T00:00:00Z"));
  document.setTitle("Owned Docling migration compatibility fixture");
  const fontBytes = await readFile(resolve(fontDirectory, "ResearchAssistantSans-Regular.ttf"));
  const font = await document.embedFont(fontBytes);
  const mathBytes = await readFile(resolve(fontDirectory, "KaTeX_Main-Regular.ttf"));
  const math = await document.embedFont(mathBytes, { subset: true });
  const latin = await document.embedFont(StandardFonts.TimesRoman);
  const sans = await document.embedFont(StandardFonts.Helvetica);
  const page = document.addPage([600, 800]);
  const expectedLines: { text: string; bbox: number[]; role: string }[] = [];
  function line(text: string, x: number, y: number, size: number, role = "text") {
    const selectedFont = /^[\x20-\x7e]*$/.test(text) ? sans : font;
    page.drawText(text, { x, y, font: selectedFont, size });
    expectedLines.push({ text, bbox: [x, 800 - y - size, x + selectedFont.widthOfTextAtSize(text, size), 800 - y], role });
  }
  line("Local document understanding", 48, 742, 25, "title");
  line("中文研究证据与可追溯来源", 48, 708, 18, "section_header");
  const left = ["Left column begins with the first claim.", "A local parser keeps original evidence.",
    "Model identity records exact file hashes.", "Text coordinates remain on the source page.",
    "Chinese and English use one OCR model.", "No network is required during inference.",
    "Every claim can return to its original PDF.", "The last left line precedes the right."];
  const right = ["Right column begins after the left column.", "Independent resources retain FP32 precision.",
    "A table has row and column structure.", "A formula retains its original bounding box.",
    "Rotation changes display coordinates.", "Scanned pages contain image bytes only.",
    "Reading order needs separate acceptance.", "Merged text keeps every source fragment."];
  for (let index = 0; index < left.length; index++) {
    line(left[index]!, 48, 660 - index * 20, 10);
    line(right[index]!, 315, 660 - index * 20, 10);
  }
  line("Table 1. Controlled observations", 48, 445, 13, "caption");
  const cells = [["Model", "Precision", "Runtime"], ["Heron", "FP32", "CPU"], ["OCRv6", "FP32", "CPU"]];
  for (let row = 0; row <= 3; row++) page.drawLine({ start: { x: 48, y: 420 - row * 32 }, end: { x: 552, y: 420 - row * 32 }, thickness: 0.7 });
  for (let col = 0; col <= 3; col++) page.drawLine({ start: { x: 48 + col * 168, y: 420 }, end: { x: 48 + col * 168, y: 324 }, thickness: 0.7 });
  cells.forEach((row, rowIndex) => row.forEach((value, colIndex) => line(value, 59 + colIndex * 168, 398 - rowIndex * 32, 13, "table_cell")));
  line("The displayed mathematical relation is", 48, 278, 13);
  page.drawText("∫", { x: 160, y: 217, size: 37, font: math });
  page.drawText("f(x) dx = x", { x: 190, y: 222, size: 22, font: latin });
  page.drawText("2", { x: 296, y: 238, size: 12, font: latin });
  page.drawText("+ C", { x: 311, y: 222, size: 22, font: latin });
  line("来源坐标保留中文字符范围", 48, 155, 18);
  line("Unicode scalar spans preserve source positions.", 48, 118, 12);
  const digital = await document.save({ useObjectStreams: false });
  const renderer = await LocalPdfium.open(digital);
  let scan: RgbImage;
  try { scan = renderer.page(0, 2).image; } finally { renderer.close(); }
  // Reload the completed document before appending raster pages.
  const output = await PDFDocument.load(digital, { updateMetadata: false });
  const embedded = await output.embedPng(png(scan));
  for (const rotation of [0, 90, 180, 270]) {
    const scannedPage = output.addPage([600, 800]);
    scannedPage.drawImage(embedded, { x: 0, y: 0, width: 600, height: 800 });
    scannedPage.setRotation(degrees(rotation));
  }
  const bytes = await output.save({ useObjectStreams: false });
  await mkdir(fixtureDirectory, { recursive: true });
  await writeFile(resolve(fixtureDirectory, "difficult-owned.pdf"), bytes);
  await writeFile(resolve(fixtureDirectory, "expected.json"), JSON.stringify({
    schemaVersion: 1, fixtureSha256: createHash("sha256").update(bytes).digest("hex"),
    generator: "tests/compatibility/docling-fixture.mts", source: "project-owned synthetic content",
    fonts: { source: "notofonts/noto-cjk@f8d157532fbfaeda587e826d4cd5b21a49186f7c",
      renamedStaticFontSha256: createHash("sha256").update(fontBytes).digest("hex"), license: "OFL-1.1",
      mathFont: "KaTeX_Main-Regular", mathFontSha256: createHash("sha256").update(mathBytes).digest("hex") },
    pages: [{ kind: "digital", rotation: 0 }, ...[0, 90, 180, 270].map((rotation) => ({ kind: "scan", rotation }))],
    pageBox: [600, 800], expectedLines, expectedTable: cells,
    formula: { bbox: [158, 544, 352, 592], expectedLabel: "formula", transcriptionRequired: false },
    unicodeCharspanUnit: "Unicode scalar values",
  }, null, 2) + "\n");
  await writeFile(resolve(fixtureDirectory, "FONT-OFL.txt"), await readFile(resolve(fontDirectory, "OFL.txt")));
  await writeFile(resolve(fixtureDirectory, "MATH-FONT-OFL.txt"), await readFile(resolve(fontDirectory, "KaTeX-OFL.txt")));
  console.log(JSON.stringify({ fixture: "difficult-owned.pdf", pages: 5, sha256: createHash("sha256").update(bytes).digest("hex") }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await generateFixture(process.argv[2]);
