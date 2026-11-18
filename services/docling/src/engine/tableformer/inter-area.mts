/** Original resample.rs:8–116 area_weights/inter_area/round_u8, MIT.
 * Ring-buffered horizontal→vertical f64 accumulation, no image-library substitute. */
import type {RgbImage} from '../../image-preprocessing.mts';
import {validateImage} from '../imageops.mts';
interface Weights {first: number; values: Float64Array;}
function areaWeights(source: number, target: number, scale: number): Weights[] {
  return Array.from({length: target}, (_, index) => {
    const firstEdge = index * scale, secondEdge = (index + 1) * scale;
    const first = Math.floor(firstEdge), end = Math.min(Math.ceil(secondEdge), source);
    return {first, values: Float64Array.from({length: Math.max(0, end - first)}, (_, offset) => {
      const position = first + offset;
      return (Math.min(position + 1, secondEdge) - Math.max(position, firstEdge)) / scale;
    })};
  });
}
const roundU8 = (value: number): number => Number.isNaN(value) ? 0 : Math.max(0, Math.min(255, Math.sign(value) * Math.round(Math.abs(value))));
export function interArea(source: RgbImage, width: number, height: number): RgbImage {
  validateImage(source);
  const horizontal = areaWeights(source.width, width, source.width / width), vertical = areaWeights(source.height, height, source.height / height);
  const stride = width * 3, raw = source.data;
  const shrinkRow = (y: number, destination: Float64Array): void => {
    for (const [index, {first, values}] of horizontal.entries()) {
      const totals = [0, 0, 0];
      for (const [tap, weight] of values.entries()) for (let channel = 0; channel < 3; channel++) {
        totals[channel] = totals[channel]! + raw[(y * source.width + first + tap) * 3 + channel]! * weight;
      }
      destination.set(totals, index * 3);
    }
  };
  const ring: {y: number; data: Float64Array}[] = [], spare: Float64Array[] = [];
  const output = new Uint8Array(stride * height), accumulator = new Float64Array(stride);
  for (const [y, {first, values}] of vertical.entries()) {
    let index = 0;
    while (index < ring.length) {
      const entry = ring[index];
      if (entry === undefined) throw new Error('original ring index');
      if (entry.y < first) {
        spare.push(entry.data);
        const last = ring.pop();
        if (last !== undefined && index < ring.length) ring[index] = last;
      } else index++;
    }
    accumulator.fill(0);
    for (const [tap, weight] of values.entries()) {
      const sourceY = first + tap;
      let row = ring.find(entry => entry.y === sourceY)?.data;
      if (row === undefined) {
        row = spare.pop() ?? new Float64Array(stride);
        shrinkRow(sourceY, row); ring.push({y: sourceY, data: row});
      }
      for (let i = 0; i < stride; i++) accumulator[i] = accumulator[i]! + row[i]! * weight;
    }
    for (let i = 0; i < stride; i++) output[y * stride + i] = roundU8(accumulator[i]!);
  }
  return {width, height, data: output};
}
