import { cropImage } from "./image-preprocessing.mts";
import { rectifyLine } from "./model-inference.mts";
import type { DoclingInference, LayoutRegion, Recognition } from "./model-inference.mts";
import { displayBox } from "./pdfium-source.mts";
import type { Box, PdfPageSource } from "./pdfium-source.mts";
import { mergeSourceFragments } from "./source-provenance.mts";
import type { Provenance } from "./source-provenance.mts";
import { inferTable } from "./tableformer.mts";
import type { TableStructure } from "./tableformer.mts";

export interface ObservedLine extends Recognition {
  bbox: Box;
  uprightBox: Box;
  provenance: Provenance[];
}
export interface ObservedFormula {
  label: "formula";
  latex: "";
  bbox: Box;
  originalText: string;
  provenance: Provenance[];
}
export interface ObservedTable extends TableStructure {
  grid: string[][];
  cellProvenance: Provenance[][];
}
export interface PageObservation {
  pageNo: number;
  rotation: number;
  width: number;
  height: number;
  sourceCharacters: number;
  sourceText: string;
  regions: LayoutRegion[];
  lines: ObservedLine[];
  formulas: ObservedFormula[];
  tables: ObservedTable[];
}

function overlap(source: Box, target: Box): number {
  const intersection = Math.max(0, Math.min(source[2], target[2]) - Math.max(source[0], target[0])) *
    Math.max(0, Math.min(source[3], target[3]) - Math.max(source[1], target[1]));
  return intersection / Math.max(1e-9, (source[2] - source[0]) * (source[3] - source[1]));
}

/** Technical observation pipeline. Full Docling document assembly has its own migration gate. */
export async function observePage(engine: DoclingInference, page: PdfPageSource): Promise<PageObservation> {
  const regions = await engine.layout(page.layoutImage, page.width, page.height);
  const detections = await engine.detect(page.image);
  const scaleX = page.image.width / page.width;
  const scaleY = page.image.height / page.height;
  const lines: ObservedLine[] = [];
  for (const detection of detections) {
    const recognition = await engine.recognizeOriented(rectifyLine(page.image, detection.quad));
    const uprightBox: Box = [detection.left / scaleX, detection.top / scaleY, detection.right / scaleX, detection.bottom / scaleY];
    const bbox = displayBox(uprightBox, page.width, page.height, page.rotation);
    lines.push({ ...recognition, bbox, uprightBox, provenance: mergeSourceFragments([
      { text: recognition.text, pageNo: page.pageNo, bbox },
    ], "").prov });
  }
  const formulas = regions.filter((region) => region.label === "formula").map((region): ObservedFormula => {
    const fragments = lines.filter((line) => overlap(line.uprightBox, region.bbox) > 0.5).map((line) =>
      ({ text: line.text, pageNo: page.pageNo, bbox: line.bbox }));
    const merged = mergeSourceFragments(fragments, " ");
    if (merged.prov.length === 0) merged.prov.push(...mergeSourceFragments([{ text: "", pageNo: page.pageNo,
      bbox: displayBox(region.bbox, page.width, page.height, page.rotation) }], "").prov);
    return { label: "formula", latex: "", bbox: displayBox(region.bbox, page.width, page.height, page.rotation),
      originalText: merged.text, provenance: merged.prov };
  });
  const tables: ObservedTable[] = [];
  for (const region of regions.filter((region) => region.label === "table")) {
    const [left, top, right, bottom] = region.bbox;
    const structure = await inferTable(engine, cropImage(page.image, left * scaleX, top * scaleY,
      right * scaleX, bottom * scaleY), region.bbox);
    const grid = Array.from({ length: structure.rows }, () => Array.from({ length: structure.columns }, () => ""));
    const cellLines = structure.cells.map((): ObservedLine[] => []);
    for (const line of lines.filter((line) => overlap(line.uprightBox, region.bbox) > 0.8)) {
      const matches = structure.cells.map((cell, index) => ({ index, score: overlap(line.uprightBox, cell.bbox) }))
        .sort((a, b) => b.score - a.score);
      if (matches[0] && matches[0].score > 0) cellLines[matches[0].index]!.push(line);
    }
    structure.cells.forEach((cell, index) => {
      const text = cellLines[index]!.map((line) => line.text).join(" ");
      for (let row = cell.row; row < cell.row + cell.rowSpan; row++) {
        for (let column = cell.column; column < cell.column + cell.columnSpan; column++) grid[row]![column] = text;
      }
    });
    const cellProvenance = cellLines.map((lines) => mergeSourceFragments(lines.map((line) =>
      ({ text: line.text, pageNo: page.pageNo, bbox: line.bbox })), " ").prov);
    tables.push({ ...structure, cells: structure.cells.map((cell) => ({ ...cell,
      bbox: displayBox(cell.bbox, page.width, page.height, page.rotation) })), grid, cellProvenance });
  }
  return { pageNo: page.pageNo, rotation: page.rotation, width: page.displayWidth, height: page.displayHeight,
    sourceCharacters: page.characters.length, sourceText: page.characters.map((character) => character.text).join(""),
    regions: regions.map((region) => ({ ...region, bbox: displayBox(region.bbox, page.width, page.height, page.rotation) })),
    lines, formulas, tables };
}
