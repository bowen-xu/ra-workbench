// Adapted from docling-pdf 2.45.7 tf_core.rs/tableformer.rs (MIT).
// See ../THIRD_PARTY_NOTICES.md for the source revision and license.
import type { Tensor } from "onnxruntime-node";
import { runtime } from "./inference-runtime.mts";
import { floatOutput } from "./model-inference.mts";
import type { DoclingInference } from "./model-inference.mts";
import type { RgbImage } from "./image-preprocessing.mts";
import type { Box } from "./pdfium-source.mts";

export interface TableCell {
  row: number;
  column: number;
  rowSpan: number;
  columnSpan: number;
  tag: number;
  modelClass: number;
  bbox: Box;
}
export interface TableStructure {
  tokens: number[];
  cells: TableCell[];
  rows: number;
  columns: number;
  completed: boolean;
}

function argmax(values: Float32Array): number {
  let best = 0;
  for (let index = 1; index < values.length; index++) if (values[index]! >= values[best]!) best = index;
  return best;
}

/** Preserve the archived encoder's CWH transpose and TableFormer normalization. */
export function tableInput(image: RgbImage): Float32Array {
  const side = 448;
  const mean = [0.94247851, 0.94254675, 0.94292611];
  const standard = [0.17910956, 0.17940403, 0.17931663];
  const data = new Float32Array(3 * side * side);
  for (let y = 0; y < side; y++) {
    const sourceY = (y + 0.5) * image.height / side - 0.5;
    const wy = sourceY - Math.floor(sourceY);
    const top = Math.max(0, Math.min(image.height - 1, Math.floor(sourceY)));
    const bottom = Math.max(0, Math.min(image.height - 1, Math.floor(sourceY) + 1));
    for (let x = 0; x < side; x++) {
      const sourceX = (x + 0.5) * image.width / side - 0.5;
      const wx = sourceX - Math.floor(sourceX);
      const left = Math.max(0, Math.min(image.width - 1, Math.floor(sourceX)));
      const right = Math.max(0, Math.min(image.width - 1, Math.floor(sourceX) + 1));
      for (let channel = 0; channel < 3; channel++) {
        const upper = image.data[(top * image.width + left) * 3 + channel]! * (1 - wx) +
          image.data[(top * image.width + right) * 3 + channel]! * wx;
        const lower = image.data[(bottom * image.width + left) * 3 + channel]! * (1 - wx) +
          image.data[(bottom * image.width + right) * 3 + channel]! * wx;
        data[channel * side * side + x * side + y] = ((upper * (1 - wy) + lower * wy) / 255 - mean[channel]!) / standard[channel]!;
      }
    }
  }
  return data;
}

class BboxBook {
  readonly tags = [2];
  readonly tokens: number[] = [];
  readonly hiddens: number[] = [];
  readonly merges = new Map<number, number>();
  rowLength = 0;
  private skip = true;
  private firstLeft = true;
  private previousUp = false;
  private bboxIndex = 0;
  private currentBboxIndex = 0;

  step(raw: number, hidden: Float32Array): boolean {
    let tag = raw === 8 ? 6 : raw;
    if (this.previousUp && tag === 6) tag = 5;
    if (tag === 3) return false;
    if (!this.skip && [5, 4, 10, 11, 12, 9, 7].includes(tag)) {
      this.hiddens.push(...hidden);
      if (!this.firstLeft) this.merges.set(this.currentBboxIndex, this.bboxIndex);
      this.bboxIndex++;
    }
    if (tag !== 6) this.firstLeft = true;
    else if (this.firstLeft) {
      this.hiddens.push(...hidden);
      this.firstLeft = false;
      this.currentBboxIndex = this.bboxIndex;
      this.merges.set(this.currentBboxIndex, -1);
      this.bboxIndex++;
    }
    this.skip = [9, 7, 8].includes(tag);
    this.previousUp = tag === 7;
    this.tokens.push(tag);
    this.tags.push(tag);
    this.rowLength = tag === 9 ? 0 : this.rowLength + 1;
    return this.rowLength < 256;
  }
}

function mergeBoxes(boxes: Box[], classes: number[], merges: Map<number, number>): { boxes: Box[]; classes: number[] } {
  const skip = new Set([...merges.values()].filter((index) => index >= 0));
  const result: { boxes: Box[]; classes: number[] } = { boxes: [], classes: [] };
  boxes.forEach((box, index) => {
    const partnerIndex = merges.get(index);
    if (partnerIndex !== undefined) {
      const partner = boxes[partnerIndex < 0 ? boxes.length - 1 : Math.min(partnerIndex, boxes.length - 1)]!;
      const width = partner[0] + partner[2] / 2 - (box[0] - box[2] / 2);
      const height = partner[1] + partner[3] / 2 - (box[1] - box[3] / 2);
      const left = box[0] - box[2] / 2;
      const top = Math.min(partner[1] - partner[3] / 2, box[1] - box[3] / 2);
      result.boxes.push([left + width / 2, top + height / 2, width, height]);
      result.classes.push(classes[index]!);
    } else if (!skip.has(index)) {
      result.boxes.push(box);
      result.classes.push(classes[index]!);
    }
  });
  return result;
}

function buildCells(tokens: number[], boxes: Box[], classes: number[], region: Box): TableCell[] {
  const grid: number[][] = [[]];
  for (const token of tokens) {
    if (token === 9) grid.push([]);
    else grid.at(-1)!.push(token);
  }
  const cells: TableCell[] = [];
  grid.forEach((row, rowIndex) => row.forEach((tag, columnIndex) => {
    if (![5, 4, 8, 10, 11, 12].includes(tag)) return;
    let columnSpan = 1;
    while ([6, 8].includes(row[columnIndex + columnSpan] ?? -1)) columnSpan++;
    let rowSpan = 1;
    while ([7, 8].includes(grid[rowIndex + rowSpan]?.[columnIndex] ?? -1)) rowSpan++;
    const box = boxes[cells.length];
    if (!box) throw new Error("DOCLING_TABLE_OUTPUT_INVALID cell has no predicted bbox");
    const width = region[2] - region[0];
    const height = region[3] - region[1];
    cells.push({ row: rowIndex, column: columnIndex, rowSpan, columnSpan, tag,
      modelClass: classes[cells.length]!, bbox: [region[0] + (box[0] - box[2] / 2) * width,
        region[1] + (box[1] - box[3] / 2) * height, region[0] + (box[0] + box[2] / 2) * width,
        region[1] + (box[1] + box[3] / 2) * height] });
  }));
  return cells;
}

export async function inferTable(engine: DoclingInference, image: RgbImage, region: Box): Promise<TableStructure> {
  const encoded = await engine.session("tableformer/encoder.onnx").run({
    image: new runtime.Tensor("float32", tableInput(image), [1, 3, 448, 448]),
  });
  const crossK = floatOutput(encoded, "cross_k");
  const crossV = floatOutput(encoded, "cross_v");
  const encoderOutput = floatOutput(encoded, "enc_out");
  const book = new BboxBook();
  let cache: Tensor = new runtime.Tensor("float32", new Float32Array(), [6, 0, 1, 512]);
  let completed = false;
  for (let step = 0; step < 1024; step++) {
    const output = await engine.session("tableformer/decoder.onnx").run({
      tags: new runtime.Tensor("int64", BigInt64Array.from(book.tags, BigInt), [book.tags.length, 1]),
      cross_k: crossK, cross_v: crossV, cache,
    });
    cache = floatOutput(output, "out_cache");
    const raw = argmax(floatOutput(output, "logits").data);
    if (!book.step(raw, floatOutput(output, "hidden").data)) {
      completed = raw === 3;
      break;
    }
  }
  if (!completed || book.hiddens.length === 0) throw new Error("DOCLING_TABLE_DECODE_INCOMPLETE bounded decoder did not complete");
  const count = book.hiddens.length / 512;
  const output = await engine.session("tableformer/bbox.onnx").run({ enc_out: encoderOutput,
    tag_h: new runtime.Tensor("float32", Float32Array.from(book.hiddens), [count, 512]),
  });
  const boxes = floatOutput(output, "boxes");
  const classes = floatOutput(output, "classes");
  if (boxes.data.length !== count * 4 || classes.data.length !== count * 3) throw new Error("DOCLING_TABLE_OUTPUT_INVALID bbox shapes");
  const coordinates = Array.from({ length: count }, (_, index): Box => [boxes.data[index * 4]!,
    boxes.data[index * 4 + 1]!, boxes.data[index * 4 + 2]!, boxes.data[index * 4 + 3]!]);
  const labels = Array.from({ length: count }, (_, index) => argmax(classes.data.subarray(index * 3, index * 3 + 3)));
  const merged = mergeBoxes(coordinates, labels, book.merges);
  const cells = buildCells(book.tokens, merged.boxes, merged.classes, region);
  return { tokens: book.tokens, cells, rows: Math.max(0, ...cells.map((cell) => cell.row + cell.rowSpan)),
    columns: Math.max(0, ...cells.map((cell) => cell.column + cell.columnSpan)), completed };
}
