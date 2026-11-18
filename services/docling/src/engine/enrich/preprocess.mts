// Original enrich.rs Idefics3 image/token preprocessing, MIT.
import type {RgbImage} from '../../image-preprocessing.mts';
import {cropImm} from '../imageops.mts';
import {resizeLanczos3} from './lanczos.mts';
const f = Math.fround;
export const TILE = 512, LONGEST_EDGE = 2048, MAX_IMAGE_SIZE = 4096, IMAGE_SEQ_LEN = 64;
const u32 = (n: number): number => Number.isNaN(n) || n < 0 ? 0 : n >= 0xffff_ffff ? 0xffff_ffff : Math.trunc(n);
export function imagePrompt(rows: number, columns: number): string {
  const image = '<image>'.repeat(IMAGE_SEQ_LEN); let prompt = '';
  for (let row = 1; row <= rows; row++) {for (let col = 1; col <= columns; col++) prompt += `<fake_token_around_image><row_${row}_col_${col}>${image}`; prompt += '\n';}
  return prompt + `\n<fake_token_around_image><global-img>${image}<fake_token_around_image>`;
}
export function rescaleToMaxLen(width: number, height: number, maximum: number): [number, number] {
  const aspect = width / height; let w: number, h: number;
  if (width >= height) {w = maximum; h = u32(w / aspect); if (h % 2) h++;}
  else {h = maximum; w = u32(h * aspect); if (w % 2) w++;}
  return [Math.max(1, w), Math.max(1, h)];
}
export function scaleBelowUpperBound(height: number, width: number, maximum: number): [number, number] {
  const aspect = width / height;
  if (width >= height && width > maximum) return [Math.max(1, u32(maximum / aspect)), maximum];
  if (height > width && height > maximum) return [maximum, Math.max(1, u32(maximum * aspect))];
  return [Math.max(1, height), Math.max(1, width)];
}
function pushNormalized(target: Float32Array, tile: RgbImage, offset: number): void {
  const n = TILE * TILE;
  for (let i = 0; i < n; i++) for (let channel = 0; channel < 3; channel++) target[offset + channel * n + i] = f(f(f(tile.data[i * 3 + channel]! / 255) * 2) - 1);
}
export function preprocessIdefics3(crop: RgbImage): [Float32Array, number, number] {
  let [width, height] = rescaleToMaxLen(crop.width, crop.height, LONGEST_EDGE);
  [height, width] = scaleBelowUpperBound(height, width, MAX_IMAGE_SIZE);
  const first = resizeLanczos3(crop, width, height);
  let tw: number, th: number;
  if (width >= height) {tw = Math.ceil(width / TILE) * TILE; const th0 = u32(tw / (width / height)); th = Math.ceil(th0 / TILE) * TILE;}
  else {th = Math.ceil(height / TILE) * TILE; const tw0 = u32(th * (width / height)); tw = Math.ceil(tw0 / TILE) * TILE;}
  const image = resizeLanczos3(first, tw, th), rows = th / TILE, columns = tw / TILE, stride = 3 * TILE * TILE;
  const data = new Float32Array((rows * columns + 1) * stride); let offset = 0;
  for (let row = 0; row < rows; row++) for (let col = 0; col < columns; col++) {pushNormalized(data, cropImm(image, col * TILE, row * TILE, TILE, TILE), offset); offset += stride;}
  pushNormalized(data, resizeLanczos3(image, TILE, TILE), offset); return [data, rows, columns];
}
export function postProcess(text: string): string {
  const end = text.indexOf('<end_of_utterance>'); let value = end < 0 ? text : text.slice(0, end);
  for (const token of ['</code>', '</formula>', '<loc_0><loc_0><loc_500><loc_500>']) value = value.replaceAll(token, '');
  return value.trimStart();
}
export function extractCodeLanguage(text: string): [string, string | null] {
  if (!text.startsWith('<_')) return [text, null];
  const rest = text.slice(2), end = rest.indexOf('_>');
  return end > 0 && !/[_>]/u.test(rest.slice(0, end)) ? [rest.slice(end + 2).trimStart(), rest.slice(0, end)] : [text, null];
}
