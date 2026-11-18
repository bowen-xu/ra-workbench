/** Original page_1024/crop_region image frame and ties-even coordinate chain. */
import type {RgbImage} from '../../image-preprocessing.mts';
import {cropImm} from '../imageops.mts';
import type {Box4} from '../document.mts';
import {f32, f32ToU32} from '../document/f32.mts';
import {cropImm} from '../imageops.mts';
import {timed} from '../timing.mts';
import {interArea} from './inter-area.mts';
function roundTiesEven(value: number): number {
  if (!Number.isFinite(value) || Number.isInteger(value)) return value;
  const lower = Math.floor(value), fraction = value - lower;
  const rounded = fraction < 0.5 ? lower : fraction > 0.5 ? lower + 1 : lower % 2 === 0 ? lower : lower + 1;
  return rounded === 0 && value < 0 ? -0 : rounded;
}
const saturatingU32 = (value: number): number => Number.isNaN(value) || value < 0 ? 0 : value >= 0xffff_ffff ? 0xffff_ffff : Math.trunc(value);
export function page1024(image: RgbImage): RgbImage {
  const scale = f32(1024 / f32(image.height)), width = f32ToU32(f32(f32(image.width) * scale));
  return timed('tableformer.inter_area', () => interArea(image, width, 1024));
}
export function cropRegion(pageHeight: number, image: RgbImage, region: Box4): RgbImage | null {
  const factor = 2 * 1024 / pageHeight;
  const coordinate = (value: number): number => roundTiesEven(f32(value)) * factor;
  const x = saturatingU32(Math.max(roundTiesEven(coordinate(region[0])), 0)), y = saturatingU32(Math.max(roundTiesEven(coordinate(region[1])), 0));
  const x2 = Math.min(saturatingU32(roundTiesEven(coordinate(region[2]))), image.width), y2 = Math.min(saturatingU32(roundTiesEven(coordinate(region[3]))), image.height);
  return x2 <= x || y2 <= y ? null : cropImm(image, x, y, x2 - x, y2 - y);
}
