/** Original detector sizing and BGR preprocessing; ocr_det.rs:86–197 (MIT). */
import type {RgbImage} from '../../image-preprocessing.mts';
import {nonempty, unsigned} from '../env.mts';
import {resizeTriangle, validateImage} from '../imageops.mts';
import {f32, f32Min, f32Max, f32Round} from '../document/f32.mts';
import {DEFAULT_MAX_SIDE, LIMIT_SIDE_LEN} from './types.mts';

let cap: number | undefined;
function maxSideCap(): number {
  if (cap === undefined) {
    const raw = nonempty('DOCLING_RS_OCR_DET_MAX_SIDE');
    const parsed = raw === null ? null : unsigned(raw, 0xffff_ffffn);
    cap = parsed === null ? DEFAULT_MAX_SIDE : Number(parsed);
  }
  return cap;
}

function u32(value: number): void {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) throw new RangeError('detector dimension requires u32');
}

export function detInputSize(w: number, h: number): [number, number] | null {
  return detInputSizeCapped(w, h, maxSideCap());
}

export function detInputSizeCapped(w: number, h: number, maxSide: number): [number, number] | null {
  u32(w); u32(h); u32(maxSide);
  if (w === 0 || h === 0) return null;
  w = f32(w); h = f32(h);
  let ratio = f32Min(w, h) < LIMIT_SIDE_LEN ? f32(LIMIT_SIDE_LEN / f32Min(w, h)) : 1;
  if (maxSide > 0 && f32(f32Max(w, h) * ratio) > f32(maxSide)) ratio = f32(f32(maxSide) / f32Max(w, h));
  // The original truncates to i64 before f32 / 32, then rounds away from zero.
  const round32 = (value: number): bigint => BigInt(Math.trunc(f32(f32Round(f32(f32(Math.trunc(value)) / 32)) * 32)));
  const rw = round32(f32(w * ratio)), rh = round32(f32(h * ratio));
  return rw > 0n && rh > 0n ? [Number(BigInt.asUintN(32, rw)), Number(BigInt.asUintN(32, rh))] : null;
}

/** Portable TypeScript image-crate-compatible path, including the
 * DOCLING_RS_SLOW_RESIZE scalar contract. A native accelerator may replace
 * this producer later without changing detector bytes. */
export function resizeBilinear(image: RgbImage, width: number, height: number): RgbImage {
  return resizeTriangle(image, width, height);
}

export function prepDetInput(image: RgbImage): [Float32Array, number, number] | null {
  validateImage(image);
  const size = detInputSize(image.width, image.height);
  if (size === null) return null;
  const [width, height] = size;
  const resized = width === image.width && height === image.height
    ? {width, height, data: image.data.slice()} : resizeBilinear(image, width, height);
  const count = width * height, data = new Float32Array(3 * count);
  for (let index = 0; index < count; index++) {
    data[index] = f32(f32(resized.data[index * 3 + 2]! / f32(127.5)) - 1);
    data[count + index] = f32(f32(resized.data[index * 3 + 1]! / f32(127.5)) - 1);
    data[2 * count + index] = f32(f32(resized.data[index * 3]! / f32(127.5)) - 1);
  }
  return [data, width, height];
}
