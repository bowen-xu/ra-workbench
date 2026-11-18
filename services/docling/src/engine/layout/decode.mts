/** Original layout.rs RT-DETR input/decode methods (MIT © 2026 Artem Kustikov). */
import type {RgbImage} from '../../image-preprocessing.mts';
import {resizeTriangle} from '../imageops.mts';
import {LABELS, type Region} from './types.mts';
import {totalCompare} from '../ocr-det/geometry.mts';
const f = Math.fround;
export const SIDE = 640;
const THRESHOLD = f(0.3);

function sigmoid(value: number): number {return f(1 / f(1 + f(Math.exp(f(-value)))));}

export function layoutInput(image: RgbImage): Float32Array {
  const count = SIDE * SIDE, data = new Float32Array(3 * count), resized = resizeTriangle(image, SIDE, SIDE);
  for (let index = 0; index < count; index++) {
    data[index] = f(resized.data[index * 3]! / 255);
    data[count + index] = f(resized.data[index * 3 + 1]! / 255);
    data[2 * count + index] = f(resized.data[index * 3 + 2]! / 255);
  }
  return data;
}

export function decodeLayout(logits: Float32Array | readonly number[], boxes: Float32Array | readonly number[], numQueries: number, numClasses: number, pageWidth: number, pageHeight: number): Region[] {
  const scored = Array.from({length: numQueries * numClasses}, (_, index) => {
    const value = logits[index];
    if (value === undefined) throw new RangeError('layout logits original slice boundary');
    return {score: sigmoid(value), index};
  });
  scored.sort((a, b) => totalCompare(b.score, a.score));
  scored.length = Math.min(scored.length, numQueries);
  const regions: Region[] = [];
  for (const {score, index} of scored) {
    if (score <= THRESHOLD) continue;
    const labelId = index % numClasses, query = Math.floor(index / numClasses);
    const cx = boxes[query * 4], cy = boxes[query * 4 + 1], width = boxes[query * 4 + 2], height = boxes[query * 4 + 3];
    if (cx === undefined || cy === undefined || width === undefined || height === undefined) throw new RangeError('layout boxes original slice boundary');
    regions.push({label: LABELS[labelId] ?? 'text', score,
      l: f(f(cx - f(width / 2)) * pageWidth), t: f(f(cy - f(height / 2)) * pageHeight),
      r: f(f(cx + f(width / 2)) * pageWidth), b: f(f(cy + f(height / 2)) * pageHeight)});
  }
  return regions;
}
