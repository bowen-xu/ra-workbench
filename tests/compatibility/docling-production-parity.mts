import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { ModelContext } from "../../services/docling/src/engine/model-context.mts";
import { toJson } from "../../services/docling/src/engine/json.mts";
import { Pipeline } from "../../services/docling/src/engine/pipeline.mts";
import { modelIdentity, readManifest } from "../../services/docling/src/model-resources.mts";

type JsonRecord = Record<string, any>;

const project = resolve(import.meta.dirname, "../..");
const fixtureDirectory = resolve(project, "tests/fixtures/docling");
const inputPath = resolve(fixtureDirectory, "difficult-owned.pdf");
const legacyPath = resolve(fixtureDirectory, "legacy-output.json");
const manifestPath = resolve(fixtureDirectory, "legacy-model-manifest.json");
const modelRoot = process.env.DOCLING_PRODUCTION_PARITY_MODEL_DIRECTORY
  ?? resolve(homedir(), ".research-assistant/services/docling-rs-v2/models",
    modelIdentity(await readManifest(manifestPath)).split(":").at(-1)!);

function hash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function textProjection(value: JsonRecord): JsonRecord {
  return {
    label: value.label,
    text: value.text,
    orig: value.orig,
    level: value.level,
    charspan: value.prov?.map((entry: JsonRecord) => entry.charspan),
  };
}

function tableProjection(value: JsonRecord): JsonRecord[] {
  return value.data.table_cells.map((cell: JsonRecord) => ({
    text: cell.text,
    rowSpan: cell.row_span,
    colSpan: cell.col_span,
    row: cell.start_row_offset_idx,
    column: cell.start_col_offset_idx,
    columnHeader: cell.column_header,
  }));
}

function bboxes(value: JsonRecord): JsonRecord[] {
  return value.prov?.map((entry: JsonRecord) => entry.bbox) ?? [];
}

assert.equal(process.env.DOCLING_RS_RENDERER, "pdfium",
  "production parity requires the verified PDFium renderer profile");
assert.equal(process.env.DOCLING_RS_FP32, "1",
  "production parity requires the verified FP32 layout profile");

const [input, legacyBytes] = await Promise.all([readFile(inputPath), readFile(legacyPath)]);
const legacyRun = JSON.parse(await readFile(resolve(fixtureDirectory, "legacy-run.json"), "utf8")) as JsonRecord;
assert.equal(hash(input), legacyRun.fixtureSha256);
assert.equal(hash(legacyBytes), legacyRun.outputSha256);
const legacy = JSON.parse(legacyBytes.toString("utf8")) as JsonRecord;
const started = performance.now();
const context = await ModelContext.open(modelRoot);
const pipeline = await Pipeline.new(context);
let candidate: JsonRecord;
try {
  pipeline.ocrScale(3);
  candidate = toJson(await pipeline.convert(input, null, "difficult-owned.pdf")) as JsonRecord;
} finally {
  await pipeline.close();
}

const legacyTexts = legacy.texts as JsonRecord[];
const candidateTexts = candidate.texts as JsonRecord[];
assert.equal(candidateTexts.length, legacyTexts.length, "production text item count changed");
assert.deepEqual(candidateTexts.map(textProjection), legacyTexts.map(textProjection));

const labelDifferences = legacyTexts.flatMap((value, index) => value.label === candidateTexts[index]!.label
  ? [] : [{index, legacy: value.label, candidate: candidateTexts[index]!.label}]);
assert.deepEqual(labelDifferences, []);

const coordinateDifferences: JsonRecord[] = [];
for (let index = 0; index < legacyTexts.length; index++) {
  const oldBoxes = bboxes(legacyTexts[index]!);
  const newBoxes = bboxes(candidateTexts[index]!);
  assert.equal(newBoxes.length, oldBoxes.length, `provenance count changed at text ${index}`);
  oldBoxes.forEach((oldBox, boxIndex) => {
    const newBox = newBoxes[boxIndex]!;
    for (const key of ["l", "t", "r", "b", "coord_origin"] as const) {
      if (key === "coord_origin") assert.equal(newBox[key], oldBox[key], `coordinate origin changed at text ${index}`);
      else if (Math.abs(newBox[key] - oldBox[key]) > 1) coordinateDifferences.push({index, key, old: oldBox[key], candidate: newBox[key]});
    }
  });
}
assert.deepEqual(coordinateDifferences, []);

const legacyTables = legacy.tables as JsonRecord[];
const candidateTables = candidate.tables as JsonRecord[];
assert.equal(candidateTables.length, legacyTables.length, "production table count changed");
assert.deepEqual(candidateTables.map(tableProjection), legacyTables.map(tableProjection));

console.log(JSON.stringify({
  passed: true,
  fixture: "difficult-owned.pdf",
  renderer: process.env.DOCLING_RS_RENDERER,
  precision: "fp32",
  textItems: candidateTexts.length,
  tables: candidateTables.length,
  exactTextAndCharspanParity: true,
  exactTableCellParity: true,
  maxAcceptedCoordinateDeltaPoints: 1,
  explicitLabelDifferences: labelDifferences,
  elapsedMs: performance.now() - started,
}));
