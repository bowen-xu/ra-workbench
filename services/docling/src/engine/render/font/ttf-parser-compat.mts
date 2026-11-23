/**
 * Node replacement for the small ttf-parser surface used by the migrated
 * renderer. Fontkit supplies real SFNT/CFF outline decoding; raw Type2 CFF
 * streams are wrapped in a minimal OpenType container before parsing. This
 * keeps the original Face/Table call sites and avoids an ambient declaration
 * that would hide a missing runtime implementation.
 */
import {createRequire} from 'node:module';
import type {Font} from '@pdf-lib/fontkit';

const createFont = (createRequire(import.meta.url)('@pdf-lib/fontkit') as {create(data: Uint8Array): Font}).create;

type FontCollection = {readonly fonts?: readonly Font[]};

/** Fontkit returns a collection wrapper for TTC input; the Rust Face API owns one face. */
function selectFont(data: Uint8Array, offset = 0): Font {
  const collection = data[0] === 0x74 && data[1] === 0x74 && data[2] === 0x63 && data[3] === 0x66;
  const value = createFont(offset > 0 && !collection ? data.slice(offset) : data) as Font & FontCollection & {_directoryPos?: number};
  if (!Array.isArray(value.fonts)) return value;
  const exact = value.fonts.find(font => (font as Font & {_directoryPos?: number})._directoryPos === offset);
  const selected = exact ?? value.fonts[0];
  if (selected === undefined) throw new Error('empty font collection');
  return selected;
}

export class GlyphId { constructor(readonly value: number) {} }
export enum PlatformId { Unicode = 0, Macintosh = 1, Windows = 3 }
export interface Matrix { sx: number; ky: number; kx: number; sy: number; tx: number; ty: number }
interface OutlineBuilder { moveTo(x: number, y: number): void; lineTo(x: number, y: number): void; quadTo(x1: number, y1: number, x: number, y: number): void; curveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void; close(): void }
interface CmapSubtable { platformId: PlatformId; encodingId: number; isUnicode(): boolean; glyphIndex(value: number): GlyphId | null }

type RawCmap = {readonly version?: unknown; readonly [key: string]: unknown};
const numberValue = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null;
const arrayValue = (value: unknown, index: number): number | null => {
  if (typeof value !== 'object' || value === null || !('get' in value) || typeof value.get !== 'function') return null;
  const result = value.get(index) as unknown;
  return numberValue(result);
};
function rawCmapGlyphIndex(table: RawCmap | undefined, code: number): number | null {
  if (table === undefined) return null;
  const version = numberValue(table.version); if (version === null) return null;
  if (version === 0) {
    const map = table.codeMap; const glyph = arrayValue(map, code);
    return glyph === null ? null : glyph;
  }
  if (version === 4) {
    const ends = table.endCode, starts = table.startCode, deltas = table.idDelta, offsets = table.idRangeOffset;
    const count = numberValue(table.segCount) ?? (numberValue(table.segCountX2) ?? 0) / 2;
    if (ends === undefined || starts === undefined || deltas === undefined || offsets === undefined) return null;
    for (let index = 0; index < count; index += 1) {
      const end = arrayValue(ends, index), start = arrayValue(starts, index);
      if (end === null || start === null || code < start || code > end) continue;
      const delta = arrayValue(deltas, index) ?? 0, rangeOffset = arrayValue(offsets, index) ?? 0;
      if (rangeOffset === 0) return (code + delta) & 0xffff;
      const glyphIndexArray = table.glyphIndexArray;
      const glyphIndex = arrayValue(glyphIndexArray, rangeOffset / 2 + (code - start) - (count - index));
      return glyphIndex === null || glyphIndex === 0 ? 0 : (glyphIndex + delta) & 0xffff;
    }
    return 0;
  }
  if (version === 6 || version === 10) {
    const first = numberValue(table.firstCode); if (first === null || code < first) return 0;
    return arrayValue(table.glyphIndices, code - first) ?? 0;
  }
  if (version === 12 || version === 13) {
    const groups = table.groups;
    if (typeof groups !== 'object' || groups === null || !('length' in groups)) return null;
    const length = numberValue(groups.length) ?? 0;
    for (let index = 0; index < length; index += 1) {
      if (!('get' in groups) || typeof groups.get !== 'function') return null;
      const group = groups.get(index) as unknown;
      if (typeof group !== 'object' || group === null) continue;
      const start = numberValue(Reflect.get(group, 'startCharCode')), end = numberValue(Reflect.get(group, 'endCharCode'));
      const glyph = numberValue(Reflect.get(group, 'glyphID'));
      if (start !== null && end !== null && glyph !== null && code >= start && code <= end) return version === 12 ? glyph + code - start : glyph;
    }
    return 0;
  }
  return null;
}

const cp = (font: Font, value: number): GlyphId | null => {
  try { const id = font.glyphForCodePoint(value).id; return id === 0 ? null : new GlyphId(id); } catch { return null; }
};
const pathTo = (font: Font, gid: GlyphId, builder: OutlineBuilder): any | null => {
  try {
    const path = font.getGlyph(gid.value).path as any;
    for (const command of path.commands as readonly {command: string; args: number[]}[]) {
      const a = command.args;
      switch (command.command) {
        case 'moveTo': builder.moveTo(a[0] ?? 0, a[1] ?? 0); break;
        case 'lineTo': builder.lineTo(a[0] ?? 0, a[1] ?? 0); break;
        case 'quadraticCurveTo': builder.quadTo(a[0] ?? 0, a[1] ?? 0, a[2] ?? 0, a[3] ?? 0); break;
        case 'bezierCurveTo': builder.curveTo(a[0] ?? 0, a[1] ?? 0, a[2] ?? 0, a[3] ?? 0, a[4] ?? 0, a[5] ?? 0); break;
        case 'closePath': builder.close(); break;
      }
    }
    return path.bbox ?? null;
  } catch { return null; }
};

class Cmap implements CmapSubtable {
  constructor(private readonly font: Font, readonly platformId: PlatformId, readonly encodingId: number, private readonly raw?: RawCmap) {}
  isUnicode(): boolean { return this.platformId === PlatformId.Unicode || this.platformId === PlatformId.Windows && [1, 10].includes(this.encodingId); }
  glyphIndex(value: number): GlyphId | null {
    const raw = rawCmapGlyphIndex(this.raw, value);
    if (raw !== null) return raw === 0 ? null : new GlyphId(raw);
    return cp(this.font, value);
  }
}

function cmapPlatform(value: unknown): PlatformId | null {
  return value === 0 ? PlatformId.Unicode : value === 1 ? PlatformId.Macintosh : value === 3 ? PlatformId.Windows : null;
}

export class CffTable {
  constructor(readonly font: Font, private readonly raw: RawCffInfo | null) {}
  static parse(data: Uint8Array): CffTable | null {
    try {
      if (data[0] === 1 || data[0] === 2) {
        const bytes = data.slice();
        const info = rawCffInfo(bytes); if (info === null) return null;
        return new CffTable(createFont(wrapRawCff(bytes, info.glyphs)), info);
      }
      const font = selectFont(data); return font.cff === undefined || font.cff === null ? null : new CffTable(font, null);
    } catch { return null; }
  }
  numberOfGlyphs(): number { return this.font.numGlyphs; }
  glyphWidth(gid: GlyphId): number | null { try { return this.font.widthOfGlyph(gid.value); } catch { return null; } }
  glyphCid(_gid: GlyphId): number | null { return null; }
  glyphName(gid: GlyphId): string | null { try { return ((this.font.getGlyph(gid.value) as any).name as string | undefined) ?? null; } catch { return null; } }
  glyphIndexByName(name: string): GlyphId | null { for (let gid = 0; gid < this.numberOfGlyphs(); gid++) if (this.glyphName(new GlyphId(gid)) === name) return new GlyphId(gid); return null; }
  glyphIndex(code: number): GlyphId | null { const mapped = this.raw?.encoding.get(code); return mapped === undefined ? (code >= 0 && code < this.numberOfGlyphs() ? new GlyphId(code) : null) : new GlyphId(mapped); }
  matrix(): Matrix { const upem = this.font.unitsPerEm > 0 ? this.font.unitsPerEm : 1000; return {sx: 1 / upem, ky: 0, kx: 0, sy: 1 / upem, tx: 0, ty: 0}; }
  outline(gid: GlyphId, builder: OutlineBuilder): boolean { if (gid.value < 0 || gid.value >= this.numberOfGlyphs()) return false; const bbox = pathTo(this.font, gid, builder); if (bbox === null) throw new Error('cff outline'); return true; }
}

export interface FaceTables { glyf: object | null; cff: CffTable | null; cmap: {subtables: CmapSubtable[]} | null }
export class Face {
  private constructor(readonly font: Font, readonly data: Uint8Array) {}
  static parse(data: Uint8Array, offset = 0): Face | null { try { return new Face(selectFont(data, Math.max(0, offset)), data); } catch { return null; } }
  unitsPerEm(): number { return this.font.unitsPerEm; }
  numberOfGlyphs(): number { return this.font.numGlyphs; }
  glyphHorAdvance(gid: GlyphId): number | null { try { return this.font.widthOfGlyph(gid.value); } catch { return null; } }
  glyphIndex(value: string): GlyphId | null { const code = value.codePointAt(0); return code === undefined ? null : cp(this.font, code); }
  glyphIndexByName(name: string): GlyphId | null { for (let gid = 0; gid < this.numberOfGlyphs(); gid++) if ((((this.font.getGlyph(gid) as any).name as string | undefined) ?? null) === name) return new GlyphId(gid); return null; }
  outlineGlyph(gid: GlyphId, builder: OutlineBuilder): any | null { return pathTo(this.font, gid, builder); }
  tables(): FaceTables {
    const cff = this.font.cff === undefined || this.font.cff === null ? null : new CffTable(this.font, null);
    const rawTables = (this.font as Font & {cmap?: {tables?: readonly {platformID?: unknown; encodingID?: unknown; table?: unknown}[]}}).cmap?.tables ?? [];
    const subtables = rawTables.flatMap(table => {
      const platform = cmapPlatform(table.platformID), encoding = numberValue(table.encodingID);
      return platform === null || encoding === null ? [] : [new Cmap(this.font, platform, encoding, table.table as RawCmap | undefined)];
    });
    if (subtables.length === 0) {subtables.push(new Cmap(this.font, PlatformId.Windows, 1), new Cmap(this.font, PlatformId.Macintosh, 0));}
    const cmap = {subtables};
    return {glyf: cff === null ? {} : null, cff, cmap};
  }
}

interface RawCffInfo { glyphs: number; encoding: Map<number, number> }
interface CffIndex { count: number; entry(i: number): Uint8Array; end: number }
function u16(data: Uint8Array, at: number): number | null { return at < 0 || at + 2 > data.length ? null : (data[at]! << 8) | data[at + 1]!; }
function index(data: Uint8Array, at: number): CffIndex | null {
  const count = u16(data, at); if (count === null) return null; if (count === 0) return {count: 0, entry: () => new Uint8Array(), end: at + 2};
  const offSize = data[at + 2]; if (offSize === undefined || offSize < 1 || offSize > 4) return null; const offsets: number[] = [];
  for (let i = 0; i <= count; i++) { let value = 0; const p = at + 3 + i * offSize; if (p + offSize > data.length) return null; for (const b of data.subarray(p, p + offSize)) value = value * 256 + b; offsets.push(value); }
  const start = at + 3 + (count + 1) * offSize - 1, end = start + offsets[count]!; if (end > data.length) return null;
  return {count, entry: (i: number) => { const s = start + offsets[i]!, e = start + offsets[i + 1]!; return data.slice(s, e); }, end };
}
function dictValues(data: Uint8Array): Map<number, number[]> {
  const out = new Map<number, number[]>(), stack: number[] = [];
  for (let i = 0; i < data.length;) { const b = data[i]!; if (b <= 21) { const op = b === 12 ? 0x0c00 | (data[++i] ?? 0) : b; out.set(op, stack.splice(0)); i++; continue; } if (b === 28 && i + 2 < data.length) { stack.push(((data[i + 1]! << 8) | data[i + 2]!) << 16 >> 16); i += 3; continue; } if (b === 29 && i + 4 < data.length) { stack.push(new DataView(data.buffer, data.byteOffset + i + 1, 4).getInt32(0, false)); i += 5; continue; } if (b === 30) { i++; while (i < data.length && (data[i]! & 0x0f) !== 0x0f && (data[i]! >> 4) !== 0x0f) i++; i++; stack.push(0); continue; } if (b >= 32 && b <= 246) { stack.push(b - 139); i++; continue; } if (b >= 247 && b <= 250) { stack.push((b - 247) * 256 + (data[i + 1] ?? 0) + 108); i += 2; continue; } if (b >= 251 && b <= 254) { stack.push(-(b - 251) * 256 - (data[i + 1] ?? 0) - 108); i += 2; continue; } i++; }
  return out;
}
function rawCffInfo(data: Uint8Array): RawCffInfo | null {
  const header = data[2]; if (header === undefined) return null; const names = index(data, header); if (names === null) return null; const top = index(data, names.end); if (top === null || top.count === 0) return null; const topMap = dictValues(top.entry(0)), strings = index(data, top.end); if (strings === null) return null; const globals = index(data, strings.end); if (globals === null) return null; const charAt = topMap.get(17)?.[0]; if (charAt === undefined) return null; const chars = index(data, charAt); if (chars === null) return null;
  const encoding = new Map<number, number>(); const encodingAt = topMap.get(16)?.[0]; if (encodingAt !== undefined && encodingAt < data.length) { const format = data[encodingAt]! & 0x7f; if (format === 0) { const n = data[encodingAt + 1] ?? 0; for (let i = 0; i < n; i++) encoding.set(data[encodingAt + 2 + i] ?? 0, i + 1); } }
  void globals; void strings; return {glyphs: chars.count, encoding};
}
function be16(value: number): Uint8Array { return Uint8Array.from([(value >>> 8) & 255, value & 255]); }
function be32(value: number): Uint8Array { return Uint8Array.from([(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]); }
function tableRecord(tag: string, data: Uint8Array): {tag: string; data: Uint8Array} { return {tag, data}; }
function wrapRawCff(cff: Uint8Array, glyphs: number): Uint8Array {
  const head = new Uint8Array(54); head.set(be32(0x00010000), 0); head.set(be32(0x5f0f3cf5), 12); head.set(be16(1000), 18); head.set(be16(16), 46); head.set(be16(2), 48);
  const hhea = new Uint8Array(36); hhea.set(be32(0x00010000), 0); hhea.set(be16(glyphs), 34);
  const maxp = new Uint8Array(6); maxp.set(be32(0x00005000), 0); maxp.set(be16(glyphs), 4);
  const hmtx = new Uint8Array(Math.max(1, glyphs) * 4); for (let i = 0; i < glyphs; i++) hmtx.set(be16(1000), i * 4);
  const post = new Uint8Array(32); post.set(be32(0x00030000), 0);
  const tables = [tableRecord('CFF ', cff), tableRecord('head', head), tableRecord('hhea', hhea), tableRecord('maxp', maxp), tableRecord('hmtx', hmtx), tableRecord('post', post)];
  const header = new Uint8Array(12); header.set(be32(0x4f54544f), 0); header.set(be16(tables.length), 4); let offset = 12 + tables.length * 16; const records: {table: typeof tables[number]; offset: number}[] = [];
  for (const table of tables) { offset = (offset + 3) & ~3; records.push({table, offset}); offset += table.data.length; }
  const output = new Uint8Array(offset); output.set(header); records.forEach(({table, offset: at}, i) => { const record = 12 + i * 16; for (let j = 0; j < 4; j++) output[record + j] = table.tag.charCodeAt(j) || 0; output.set(be32(at), record + 8); output.set(be32(table.data.length), record + 12); output.set(table.data, at); }); return output;
}

export namespace cff {
  export const Table = CffTable;
  export type Table = CffTable;
  export type Matrix = import('./ttf-parser-compat.mts').Matrix;
}
