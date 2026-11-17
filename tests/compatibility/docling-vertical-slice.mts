import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runtime } from "../../services/docling/src/inference-runtime.mts";
import { decodeLegacyDocument } from "./docling-baseline.mts";
import { DoclingInference } from "../../services/docling/src/model-inference.mts";
import { modelIdentity, PARSER_IDENTITY, readManifest } from "../../services/docling/src/model-resources.mts";
import { LocalPdfium } from "../../services/docling/src/pdfium-source.mts";
import { observePage } from "../../services/docling/src/vertical-slice.mts";
import type { PageObservation } from "../../services/docling/src/vertical-slice.mts";
import type { Box } from "../../services/docling/src/pdfium-source.mts";

const here = dirname(fileURLToPath(import.meta.url));
const project = resolve(here, "../..");
const fixtures = resolve(here, "../fixtures/docling");
const outputDirectory = resolve(project, ".tmp/docling-spike");
function hash(bytes: Uint8Array): string { return createHash("sha256").update(bytes).digest("hex"); }
const sourcePaths = ["detection-geometry.mts", "image-preprocessing.mts", "inference-runtime.mts",
  "model-inference.mts", "model-resources.mts", "pdfium-source.mts", "source-provenance.mts",
  "tableformer.mts", "vertical-slice.mts"].map((path) => `services/docling/src/${path}`);
sourcePaths.push("tests/compatibility/docling-vertical-slice.mts", "tests/compatibility/docling-baseline.mts");
const sourceFiles = await Promise.all(sourcePaths.map(async (path) => ({ path,
  sha256: hash(await readFile(resolve(project, path))),
})));
function object(value: unknown): Record<string, unknown> {
  assert.ok(value !== null && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}
const expected = object(JSON.parse(await readFile(resolve(fixtures, "expected.json"), "utf8")) as unknown);
const input = await readFile(resolve(fixtures, "difficult-owned.pdf"));
assert.equal(hash(input), expected.fixtureSha256, "the accepted synthetic PDF bytes must remain fixed");
const legacyBytes = await readFile(resolve(fixtures, "legacy-output.json"));
const legacyRun = object(JSON.parse(await readFile(resolve(fixtures, "legacy-run.json"), "utf8")) as unknown);
assert.equal(hash(input), legacyRun.fixtureSha256);
assert.equal(hash(legacyBytes), legacyRun.outputSha256);
const legacy = decodeLegacyDocument(JSON.parse(legacyBytes.toString("utf8")) as unknown);
const manifest = await readManifest(resolve(fixtures, "legacy-model-manifest.json"));
const identity = modelIdentity(manifest);
const modelDirectory = process.env.DOCLING_SPIKE_MODEL_DIRECTORY ?? resolve(homedir(),
  ".research-assistant/services/docling-rs-v2/models", identity.split(":").at(-1)!);
const started = performance.now();
const engine = await DoclingInference.open(modelDirectory, manifest);
const loadedMs = performance.now() - started;
const graphMetadata = [...engine.sessions].map(([file, session]) => ({
  file, inputs: session.inputMetadata, outputs: session.outputMetadata,
}));
assert.equal(graphMetadata.length, 7);
let pdf: LocalPdfium | undefined;
const observations: PageObservation[] = [];
const comparisons: Record<string, unknown>[] = [];
const expectedTable = [["Model", "Precision", "Runtime"], ["Heron", "FP32", "CPU"], ["OCRv6", "FP32", "CPU"]];
const chinese = ["中文研究证据与可追溯来源", "来源坐标保留中文字符范围"];
try {
  pdf = await LocalPdfium.open(input);
  assert.equal(pdf.pageCount, 5);
  for (let index = 0; index < pdf.pageCount; index++) {
    const pageStarted = performance.now();
    const page = pdf.page(index);
    assert.equal(page.rotation, [0, 0, 90, 180, 270][index]);
    if (index > 0) assert.equal(page.characters.length, 0, "scans cannot fall back to an embedded text layer");
    else for (const text of chinese) assert.ok(page.characters.map((character) => character.text).join("").includes(text));
    const observation = await observePage(engine, page);
    assert.equal(observation.formulas.length, 1, "the detected expression must retain formula identity");
    assert.equal(observation.formulas[0]!.latex, "", "this bundle has no formula-transcription model");
    assert.ok(observation.formulas[0]!.provenance.length > 0);
    assert.equal(observation.tables.length, 1, "the pinned table must reach TableFormer");
    assert.deepEqual(observation.tables[0]!.grid, expectedTable, "table model output and OCR must reconstruct all nine cells");
    for (const text of chinese) assert.ok(observation.lines.some((line) => line.text === text), "Chinese OCR exact match");
    for (const line of observation.lines) {
      assert.ok(line.bbox.every(Number.isFinite));
      assert.ok(line.bbox[0] >= 0 && line.bbox[1] >= 0 && line.bbox[2] <= observation.width && line.bbox[3] <= observation.height);
      assert.deepEqual(line.provenance[0]!.charspan, [0, [...line.text].length]);
      assert.equal(line.provenance[0]!.page_no, index + 1);
    }
    observations.push(observation);
    const prior = legacy.texts.filter((text) => text.provenance.some((source) => source.pageNo === index + 1));
    const matched = prior.flatMap((text) => {
      const next = observation.lines.find((line) => line.text === text.original);
      if (!next) return [];
      const source = text.provenance.find((source) => source.pageNo === index + 1)!;
      return [{ text: text.original, source: source.bbox, candidate: next.bbox,
        maxCoordinateDelta: Math.max(...source.bbox.map((value, position) => Math.abs(value - next.bbox[position]!))),
        legacyCharspan: source.charspan, candidateCharspan: next.provenance[0]!.charspan }];
    });
    const commonText = new Set(matched.map((text) => text.text));
    const legacyOrder = prior.map((text) => text.original).filter((text) => commonText.has(text));
    const candidateOrder = observation.lines.map((line) => line.text).filter((text) => commonText.has(text));
    const oldTable = legacy.tables.find((table) => table.provenance[0]?.pageNo === index + 1);
    const tableTextEqual = oldTable?.cells.every((cell) => observation.tables[0]!.grid[cell.row]?.[cell.column] === cell.text) ?? false;
    const delta = (left: Box, right: Box) => Math.max(...left.map((value, position) => Math.abs(value - right[position]!)));
    const rotatedReference = index > 1 ? observations[1] : undefined;
    const uprightRotationRasterInvariant = rotatedReference ? observation.lines.length === rotatedReference.lines.length &&
      observation.lines.every((line, lineIndex) => line.text === rotatedReference.lines[lineIndex]!.text &&
        delta(line.uprightBox, rotatedReference.lines[lineIndex]!.uprightBox) === 0) : null;
    if (index > 1) assert.equal(uprightRotationRasterInvariant, true, "rotation must preserve upright OCR text and coordinates");
    comparisons.push({ pageNo: index + 1, rotation: page.rotation, elapsedMs: performance.now() - pageStarted,
      ocrLines: observation.lines.length, chineseExactMatches: chinese.length, tableGridEqualToExpected: true,
      tableGridEqualToLegacy: tableTextEqual, formulaDetections: observation.formulas.length,
      legacyFormulaItems: prior.filter((text) => text.label === "formula").length,
      exactLegacyTextMatches: matched.length, legacyTextItems: prior.length,
      maxMatchedTextCoordinateDeltaPoints: Math.max(0, ...matched.map((text) => text.maxCoordinateDelta)),
      matchingTextCharspansEqualToLegacy: matched.filter((text) => JSON.stringify(text.legacyCharspan) === JSON.stringify(text.candidateCharspan)).length,
      matchingTextCoordinateDetails: matched,
      matchingTextOrderEqualToLegacy: JSON.stringify(legacyOrder) === JSON.stringify(candidateOrder), legacyOrder, candidateOrder,
      legacyUnmatchedText: prior.filter((text) => !commonText.has(text.original)).map((text) => ({ text: text.original, label: text.label })),
      uprightRotationRasterInvariant,
    });
    console.log(JSON.stringify({ page: index + 1, rotation: page.rotation, lines: observation.lines.length,
      table: `${observation.tables[0]!.rows}x${observation.tables[0]!.columns}`, formulas: observation.formulas.length }));
  }
} finally {
  pdf?.close();
  await engine.close();
}
const report = {
  schemaVersion: 1, completeParserParity: false, parserIdentity: PARSER_IDENTITY, modelIdentity: identity,
  sourceFiles,
  precision: "fp32", executionProvider: "cpu", modelFilesVerified: manifest.files.length, modelGraphsLoaded: 7,
  graphMetadata,
  runtime: { node: process.version, onnx: runtime.env.versions, telemetryDisabled: process.env.ORT_DISABLE_TELEMETRY === "1",
    platform: process.platform, arch: process.arch,
    renderer: "@embedpdf/pdfium@2.15.1", intraOpThreads: 1, interOpThreads: 1 },
  fixtureSha256: hash(input), legacyOutputSha256: hash(legacyBytes), loadedMs,
  elapsedMs: performance.now() - started, rssBytesAfterClose: process.memoryUsage().rss,
  passedContracts: ["all declared file hashes and FP32 CPU graph loading", "PDF raster and Heron layout inference",
    "DB text detection, text-line orientation and PP-OCRv6 CTC", "exact Chinese text on digital and scanned pages",
    "TableFormer 3x3 cell structure and OCR cell text", "display-coordinate provenance across four rotations",
    "Unicode-scalar character spans and separate parser identity"],
  remainingGates: ["complete layout cluster postprocessing, reading-order and DoclingDocument assembly parity",
    "OCR resize/quad warp and TableFormer float preprocessing tensor comparison with the archived engine",
    "complex merged/table spans and broader licensed difficult-document corpus",
    "production service leases, progress/cancellation, isolation, packaging and platform/RSS acceptance"],
  comparisons,
};
await mkdir(outputDirectory, { recursive: true });
await writeFile(resolve(outputDirectory, "typescript-observations.json"), JSON.stringify(observations, null, 2) + "\n");
await writeFile(resolve(outputDirectory, "report.json"), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ passed: true, verticalSlicePages: observations.length, completeParserParity: false,
  report: resolve(outputDirectory, "report.json"), elapsedMs: report.elapsedMs }));
