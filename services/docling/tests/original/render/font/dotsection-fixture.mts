// Complete synthetic CFF INDEX/DICT/charstring/outline fixture from font/dotsection.rs tests (MIT).
import assert from 'node:assert/strict';
import * as ttfParser from '../../../../src/engine/render/font/ttf-parser-compat.mts';
import {f32Min, f32Max} from '../../../../src/engine/document/f32.mts';
const u16 = (value: number): Buffer => {const result = Buffer.alloc(2); result.writeUInt16BE(value & 0xffff); return result;};
export function index(entries: readonly Uint8Array[]): Buffer {const output = [u16(entries.length)]; if (entries.length === 0) return Buffer.concat(output); output.push(Buffer.from([2])); let offset = 1; output.push(u16(offset)); for (const entry of entries) {offset += entry.length; output.push(u16(offset));} output.push(...entries.map(entry => Buffer.from(entry))); return Buffer.concat(output);}
export function int(value: number): Buffer {const output = Buffer.alloc(5); output[0] = 29; output.writeInt32BE(value, 1); return output;}
export function n(value: number): Buffer {if (value >= -107 && value <= 107) return Buffer.from([value + 139]); const output = Buffer.alloc(3); output[0] = 28; output.writeInt16BE((value << 16) >> 16, 1); return output;}
export const cs = (parts: readonly Uint8Array[]): Buffer => Buffer.concat(parts);
export const font = (): Buffer => fontWith(Buffer.from([12, 0]));
export function fontWith(dot: Uint8Array): Buffer {
  const notdef = cs([Buffer.from([14])]), period = cs([n(100), n(0), n(106), Buffer.from([1]), n(87), n(104), Buffer.from([3]), n(191), n(106), Buffer.from([21]), dot, n(-104), n(-106), n(104), Buffer.from([6, 14])]);
  const i = cs([n(0), n(100), n(500), n(100), Buffer.from([18]), n(67), n(88), Buffer.from([19, 0b11100000]), n(155), n(400), Buffer.from([21]), n(-88), n(-400), n(88), Buffer.from([6]), n(-107), Buffer.from([10, 14])]);
  const dotSubr = cs([n(500), Buffer.from([4, 12, 0]), n(100), n(-88), n(-100), Buffer.from([7, 11])]), charset = Buffer.from([0, 0, 15, 0, 74]);
  const header = Buffer.from([1, 0, 4, 4]), names = index([Buffer.from('T')]), strings = index([]), gsubrs = index([]), chars = index([notdef, period, i]), subrs = index([dotSubr]), privateBytes = cs([int(6), Buffer.from([19])]);
  const top = (charsetAt: number, csAt: number, privateAt: number): Buffer => cs([int(charsetAt), Buffer.from([15]), int(csAt), Buffer.from([17]), int(privateBytes.length), int(privateAt), Buffer.from([18])]);
  const topLength = index([top(0, 0, 0)]).length, charsetAt = header.length + names.length + topLength + strings.length + gsubrs.length, csAt = charsetAt + charset.length, privateAt = csAt + chars.length;
  return cs([header, names, index([top(charsetAt, csAt, privateAt)]), strings, gsubrs, charset, chars, privateBytes, subrs]);
}
export class Bounds {
  left = 3.4028234663852886e38; top = 3.4028234663852886e38; right = -3.4028234663852886e38; bottom = -3.4028234663852886e38; count = 0;
  moveTo(x: number, y: number): void {this.lineTo(x, y);}
  lineTo(x: number, y: number): void {this.left = f32Min(this.left, x); this.top = f32Min(this.top, y); this.right = f32Max(this.right, x); this.bottom = f32Max(this.bottom, y); this.count++;}
  quadTo(_x1: number, _y1: number, x: number, y: number): void {this.lineTo(x, y);}
  curveTo(_x1: number, _y1: number, _x2: number, _y2: number, x: number, y: number): void {this.lineTo(x, y);}
  close(): void {} // The original OutlineBuilder fixture has an empty close callback.
}
export function outline(data: Uint8Array, gid: number): readonly [boolean, Bounds] {const table = ttfParser.cff.Table.parse(data); assert.ok(table !== null, 'parses'); const bounds = new Bounds(); let ok = true; try {table.outline(new ttfParser.GlyphId(gid), bounds);} catch {ok = false;} return [ok, bounds];}
