/** Complete DB mask/components/filter/sort and coverage, ocr_det.rs (MIT). */
import {f32 as f, f32Min as min, f32Max as max, f32Round} from '../document/f32.mts';
import {isTextLabel} from '../ocr-prep.mts';
import {isTableLike} from '../assembly/overlap.mts';
import type {Region} from '../layout/types.mts';
import type {TextCell} from '../pdfium-backend/page.mts';
import {boxScoreFast, minAreaRect, side, totalCompare, unclip} from './geometry.mts';
import {DetBox, BOX_SORT_Y_THRESHOLD, BOX_THRESH, MIN_SIZE, THRESH, type Point, type Quad} from './types.mts';

export function dbBoxes(probability: Float32Array | readonly number[], width: number, height: number, destWidth: number, destHeight: number): DetBox[] {
  if (probability.length < width * height || width === 0 || height === 0) return [];
  const segmented = (x: number, y: number): boolean => probability[y * width + x]! > THRESH;
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    mask[y * width + x] = Number(segmented(x, y)
      || x > 0 && segmented(x - 1, y)
      || y > 0 && segmented(x, y - 1)
      || x > 0 && y > 0 && segmented(x - 1, y - 1));
  }
  const quads: {quad: Quad; score: number}[] = [];
  const seen = new Uint8Array(width * height), stack: number[] = [], component: number[] = [];
  for (let start = 0; start < width * height; start++) {
    if (!mask[start] || seen[start]) continue;
    component.length = 0; seen[start] = 1; stack.push(start);
    while (stack.length > 0) {
      const index = stack.pop();
      if (index === undefined) throw new Error('nonempty original component stack');
      component.push(index);
      const x = index % width, y = Math.floor(index / width);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = ny * width + nx;
        if (mask[next] && !seen[next]) {seen[next] = 1; stack.push(next);}
      }
    }
    if (quads.length >= 1000) break;
    const boundary: Point[] = [];
    for (const index of component) {
      const x = index % width, y = Math.floor(index / width);
      if (x === 0 || y === 0 || x + 1 === width || y + 1 === height
        || !mask[index - 1] || !mask[index + 1] || !mask[index - width] || !mask[index + width]) boundary.push([f(x), f(y)]);
    }
    const rectangle = minAreaRect(boundary);
    if (rectangle === null || rectangle[1] < MIN_SIZE) continue;
    const score = boxScoreFast(probability, width, height, rectangle[0]);
    if (score < BOX_THRESH) continue;
    const expanded = unclip(rectangle[0]);
    if (expanded === null || expanded[1] < MIN_SIZE + 2) continue;
    const map = ([x, y]: Point): Point => [
      Math.max(0, Math.min(f32Round(f(f(x / f(width)) * f(destWidth))), f(destWidth))),
      Math.max(0, Math.min(f32Round(f(f(y / f(height)) * f(destHeight))), f(destHeight))),
    ];
    const q = expanded[0];
    quads.push({quad: [map(q[0]), map(q[1]), map(q[2]), map(q[3])], score});
  }
  const boxes: DetBox[] = [];
  for (const {quad, score} of quads) {
    const width = Math.floor(side(quad[0], quad[1])), height = Math.floor(side(quad[0], quad[3]));
    if (width <= 3 || height <= 3) continue;
    const limit = f(3.4028234663852886e38);
    boxes.push(new DetBox(
      quad.reduce((value, point) => min(value, point[0]), limit),
      quad.reduce((value, point) => min(value, point[1]), limit),
      quad.reduce((value, point) => max(value, point[0]), -limit),
      quad.reduce((value, point) => max(value, point[1]), -limit), score, quad,
    ));
  }
  sortBoxes(boxes);
  return boxes;
}

export function sortBoxes(boxes: DetBox[]): void {
  boxes.sort((a, b) => totalCompare(a.t, b.t) || totalCompare(a.l, b.l));
  for (let index = 0; index < boxes.length - 1; index++) {
    let j = index;
    while (true) {
      const upper = boxes[j], lower = boxes[j + 1];
      if (upper === undefined || lower === undefined) throw new Error('original adjacent sort indices');
      if (Math.abs(f(lower.t - upper.t)) < BOX_SORT_Y_THRESHOLD && lower.l < upper.l) {
        boxes[j] = lower; boxes[j + 1] = upper;
      } else break;
      if (j === 0) break;
      j--;
    }
  }
}

export function uncoveredLines(detected: readonly DetBox[], scale: number, regions: readonly Region[], cells: readonly TextCell[]): Region[] {
  const accepted: Region[] = [];
  for (const box of detected) {
    const d: Region = {label: 'text', score: box.score, l: f(box.l / scale), t: f(box.t / scale), r: f(box.r / scale), b: f(box.b / scale)};
    const area = max(f(f(d.r - d.l) * f(d.b - d.t)), 1);
    const intersection = (l: number, t: number, r: number, b: number): number => f(
      max(f(min(d.r, r) - max(d.l, l)), 0) * max(f(min(d.b, b) - max(d.t, t)), 0),
    );
    const inRegion = regions.some(region => (isTextLabel(region.label) || isTableLike(region.label))
      && f(intersection(region.l, region.t, region.r, region.b) / area) > f(0.5));
    let sum = 0;
    for (const cell of cells) sum = f(sum + intersection(cell.l, cell.t, cell.r, cell.b));
    const byCells = f(sum / area);
    const byAccepted = accepted.some(previous => f(intersection(previous.l, previous.t, previous.r, previous.b) / area) > f(0.3));
    if (!inRegion && byCells <= f(0.3) && !byAccepted) accepted.push(d);
  }
  return accepted;
}
