/** Original content.rs clipping geometry / shading helpers / BitReader (MIT). */
import {Color, FillRule, GradientStop, Mask, Path, Point, Rect, Transform} from 'tiny-skia';
import {hashBytes} from '../../textparse/font-hash.mts';
import {Box2} from '../geom.mts';
import {ColorSpace, toU8} from '../color.mts';
import type {Function} from '../function.mts';
export const MAX_OPS = 2_000_000, MAX_DEPTH = 14;
export type Rgb = readonly [number, number, number];
export type Pair = readonly [number, number];
export type Vertex = readonly [Pair, Rgb];
export type Triangle = readonly [readonly [Pair, Pair, Pair], Rgb];
export type Patch = readonly [readonly Pair[], Rgb];
export type Triangle = readonly [readonly [Pair, Pair, Pair], Rgb];
export type Patch = readonly [readonly Pair[], Rgb];
export function shapeMask(width: number, height: number, device: Path, rule: FillRule, keep: Box2, parent: Mask | null): Mask | null {
  const mask = Mask.new(width, height); if (mask === null) return null;
  mask.fillPath(device, rule, true, Transform.identity()); const bounds = device.bounds();
  const bx0 = Math.min(Math.max(0, Math.floor(bounds.left())), width), by0 = Math.min(Math.max(0, Math.floor(bounds.top())), height);
  const bx1 = Math.min(Math.max(0, Math.ceil(bounds.right())) + 1, width), by1 = Math.min(Math.max(0, Math.ceil(bounds.bottom())) + 1, height);
  const clamp = (value: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, value));
  const kx0 = clamp(Math.max(0, Math.floor(keep.x0)), bx0, bx1), ky0 = clamp(Math.max(0, Math.floor(keep.y0)), by0, by1);
  const kx1 = clamp(Math.max(0, Math.ceil(keep.x1)), kx0, bx1), ky1 = clamp(Math.max(0, Math.ceil(keep.y1)), ky0, by1);
  const edge = (index: number, lo: number, hi: number): number => clamp(Math.min(index + 1, hi) - Math.max(index, lo), 0, 1);
  const fx = Array.from({length: kx1 - kx0}, (_, index) => edge(kx0 + index, keep.x0, keep.x1)), plainX = fx.every(value => value >= 1), data: Uint8Array = mask.dataMut(), parentData: Uint8Array | null = parent?.data() ?? null;
  for (let y = by0; y < by1; y++) {
    const start = y * width;
    if (y < ky0 || y >= ky1) {data.fill(0, start + bx0, start + bx1); continue;}
    data.fill(0, start + bx0, start + kx0); data.fill(0, start + kx1, start + bx1);
    const fy = edge(y, keep.y0, keep.y1); if (parentData === null && plainX && fy >= 1) continue;
    for (let x = kx0; x < kx1; x++) {let coverage = data[start + x]! * fy * fx[x - kx0]!; if (parentData !== null) coverage = coverage * parentData[start + x]! / 255; data[start + x] = clamp(Math.round(coverage), 0, 255);}
  }
  return mask;
}
export function pathHash(path: Path, clip: Box2): bigint {
  const points: readonly Point[] = path.points(), verbs: readonly number[] = path.verbs();
  const bytes = new Uint8Array(points.length * 8 + verbs.length + 32), view = new DataView(bytes.buffer); let offset = 0;
  for (const point of points) {view.setFloat32(offset, point.x, true); view.setFloat32(offset + 4, point.y, true); offset += 8;}
  for (const verb of verbs) bytes[offset++] = verb;
  for (const value of [clip.x0, clip.y0, clip.x1, clip.y1]) {view.setFloat64(offset, value, true); offset += 8;}
  return hashBytes(bytes);
}
function onCorner(point: Point, bounds: Rect): boolean {const epsilon = Math.fround(1e-3); return (Math.abs(Math.fround(point.x - bounds.left())) <= epsilon || Math.abs(Math.fround(point.x - bounds.right())) <= epsilon) && (Math.abs(Math.fround(point.y - bounds.top())) <= epsilon || Math.abs(Math.fround(point.y - bounds.bottom())) <= epsilon);}
export function devicePathIsRect(path: Path): boolean {
  const bounds = path.bounds(); if (bounds.width() <= Math.fround(1e-3) || bounds.height() <= Math.fround(1e-3)) return false;
  let moves = 0, points = 0;
  for (const segment of path.segments()) switch (segment.kind) {
    case 'MoveTo': moves++; if (moves > 1 || !onCorner(segment.point, bounds)) return false; points++; break;
    case 'LineTo': if (!onCorner(segment.point, bounds)) return false; points++; break;
    case 'Close': break;
    default: return false;
  }
  return points >= 4 && points <= 5;
}
export function mean3(colours: readonly [Rgb, Rgb, Rgb]): Rgb {return [(colours[0][0] + colours[1][0] + colours[2][0]) / 3, (colours[0][1] + colours[1][1] + colours[2][1]) / 3, (colours[0][2] + colours[1][2] + colours[2][2]) / 3];}
export function mean4(colours: readonly Rgb[]): Rgb {const count = Math.max(colours.length, 1), out = [0, 0, 0]; for (const colour of colours) for (let channel = 0; channel < 3; channel++) out[channel] = out[channel]! + colour[channel]! / count; return [out[0]!, out[1]!, out[2]!];}
export function sampleStops(function_: Function, colourSpace: ColorSpace, domain: readonly number[], alpha: number, extendStart: boolean, extendEnd: boolean): GradientStop[] {
  const start = domain[0] ?? 0, end = domain[1] ?? 1, count = 64, stops: GradientStop[] = [], a = toU8(alpha), guard = 1 / 1024;
  for (let index = 0; index <= count; index++) {
    const position = index / count, value = start + (end - start) * position, rgb = colourSpace.toRgb(function_.eval([value])) ?? [0, 0, 0];
    const colour = Color.fromRgba8(toU8(rgb[0]), toU8(rgb[1]), toU8(rgb[2]), a), at = !extendStart && index === 0 ? guard : !extendEnd && index === count ? 1 - guard : position;
    stops.push(GradientStop.new(Math.fround(at), colour));
  }
  if (!extendStart) stops.unshift(GradientStop.new(0, Color.TRANSPARENT)); if (!extendEnd) stops.push(GradientStop.new(1, Color.TRANSPARENT)); return stops;
}
export class BitReader {
  private position = 0;
  constructor(private readonly data: Uint8Array) {}
  read(bits: number): number | null {
    if (this.position + bits > this.data.length * 8) return null;
    let value = 0n;
    for (let index = 0; index < bits; index++) {value = BigInt.asUintN(64, (value << 1n) | BigInt((this.data[Math.floor(this.position / 8)]! >> (7 - this.position % 8)) & 1)); this.position++;}
    return Number(BigInt.asUintN(32, value));
  }
  align(): void {this.position = Math.ceil(this.position / 8) * 8;}
}
