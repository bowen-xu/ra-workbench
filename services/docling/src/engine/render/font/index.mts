/** Original PDF renderer font loading, code/glyph selection and document cache. */
import * as ttfParser from './ttf-parser-compat.mts';
import type * as tinySkia from 'tiny-skia';
import type { ObjectId, PdfDictionary, PdfDocument, PdfObject, PdfStream } from '../../pdf/object-model.mts';
import { Mat } from '../geom.mts';
import { asDict, asStream, deref, get, getDict, getInt, getName, getNum, num, nums, streamData, formatDictionaryDebug } from '../objects.mts';
import { glyphNameToChar } from '../../textparse/encodings.mts';
import { parseToUnicode } from '../../textparse/cmap.mts';
import { widthsFor, type Std14Widths } from '../../std14.mts';
import { CMap } from './cmap.mts';
import * as encodings from './encodings.mts';
import * as fallback from './fallback.mts';
import { Type1Font } from './type1.mts';
import { sfntProgram, cffProgram, outlineFace, outlineCff } from './program.mts';
import type { CidToGid, GlyphPath, Program, Type3 } from './types.mts';
export type { GlyphPath, Type3 } from './types.mts';
export * as cmap from './cmap.mts';
export * as dotsection from './dotsection.mts';
export * as encodings from './encodings.mts';
export * as fallback from './fallback.mts';
export * as type1 from './type1.mts';

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);
const is = (data: Uint8Array | null, s: string): boolean => data !== null && data.length === s.length && data.every((b, i) => b === s.charCodeAt(i));
const starts = (data: Uint8Array, prefix: readonly number[]): boolean => data.length >= prefix.length && prefix.every((b, i) => data[i] === b);
const lower = (s: string): string => s.replace(/[A-Z]/g, c => c.toLowerCase());
const u32 = (v: number): number => Number.isNaN(v) || v < 0 ? 0 : v >= 0xffffffff ? 0xffffffff : Math.trunc(v);
const i64 = (v: number): bigint => Number.isNaN(v) ? 0n : v <= -9223372036854775808 ? -(1n << 63n) : v >= 9223372036854775808 ? (1n << 63n) - 1n : BigInt(Math.trunc(v));
const scalar = (v: number): string | null => v > 0x10ffff || (v >= 0xd800 && v <= 0xdfff) ? null : String.fromCodePoint(v);
function decoded(doc: PdfDocument, stream: PdfStream): Uint8Array | null { try { return streamData(doc, stream); } catch { return null; } }
function descriptor(doc: PdfDocument, fdict: PdfDictionary, composite: boolean): PdfDictionary | null {
  const owner = composite ? descendant(doc, fdict) : fdict;
  return owner === null ? null : getDict(doc, owner, 'FontDescriptor');
}
function descendant(doc: PdfDocument, fdict: PdfDictionary): PdfDictionary | null {
  const object = get(doc, fdict, 'DescendantFonts');
  if (object?.kind === 'array') return object.value[0] === undefined ? null : asDict(doc, object.value[0]);
  return object?.kind === 'dictionary' ? object.value : null;
}
function baseFontName(doc: PdfDocument, fdict: PdfDictionary): string {
  const raw = new TextDecoder().decode(getName(doc, fdict, 'BaseFont') ?? new Uint8Array());
  const plus = raw.indexOf('+');
  return plus >= 0 && /^[A-Z]{6}$/.test(raw.slice(0, plus)) ? raw.slice(plus + 1) : raw;
}
interface FontState {
  composite: boolean; type3: Type3 | null; program: Program; encodingNames: Map<number, string>;
  hasBaseEncoding: boolean; symbolic: boolean; cmap: CMap | null; cidToGid: CidToGid;
  widths: Map<number, number>; defaultWidth: number | null; toUnicode: Map<number, string>;
  std14: Std14Widths | null; vertical: boolean; isDingbats: boolean; isSymbolFace: boolean;
}

export class LoadedFont {
  readonly composite: boolean; readonly type3: Type3 | null; readonly vertical: boolean;
  private readonly program: Program; private readonly encodingNames: Map<number, string>;
  private readonly hasBaseEncoding: boolean; private readonly symbolic: boolean; private readonly cmap: CMap | null;
  private readonly cidToGid: CidToGid; private readonly widths: Map<number, number>; private readonly defaultWidth: number | null;
  private readonly toUnicode: Map<number, string>; private readonly std14: Std14Widths | null;
  private readonly isDingbats: boolean; private readonly isSymbolFace: boolean;
  private readonly cache = new Map<number, tinySkia.Path | null>();
  private readonly advanceCache = new Map<number, number>();
  constructor(st: FontState) {
    this.composite = st.composite; this.type3 = st.type3; this.program = st.program; this.encodingNames = st.encodingNames;
    this.hasBaseEncoding = st.hasBaseEncoding; this.symbolic = st.symbolic; this.cmap = st.cmap; this.cidToGid = st.cidToGid;
    this.widths = st.widths; this.defaultWidth = st.defaultWidth; this.toUnicode = st.toUnicode; this.std14 = st.std14;
    this.vertical = st.vertical; this.isDingbats = st.isDingbats; this.isSymbolFace = st.isSymbolFace;
  }
  static load(doc: PdfDocument, fdict: PdfDictionary): LoadedFont {
    const subtype = getName(doc, fdict, 'Subtype'), composite = is(subtype, 'Type0'), baseFont = baseFontName(doc, fdict);
    const desc = descriptor(doc, fdict, composite), flags = desc === null ? null : getInt(doc, desc, 'Flags');
    const symbolicFlag = flags !== null && (flags & 4n) !== 0n && (flags & 32n) === 0n;
    let program: Program = { kind: 'None' };
    if (desc !== null) {
      const file2 = desc.get('FontFile2'), s2 = file2 === undefined ? null : asStream(doc, file2);
      if (s2 !== null) { const data = decoded(doc, s2); if (data !== null) program = sfntProgram(data) ?? { kind: 'None' }; }
      if (program.kind === 'None') {
        const file3 = desc.get('FontFile3'), s3 = file3 === undefined ? null : asStream(doc, file3);
        if (s3 !== null) {
          const data = decoded(doc, s3);
          if (data !== null) {
            const st = getName(doc, s3.dict, 'Subtype');
            program = (is(st, 'OpenType') || starts(data, [79, 84, 84, 79]) || starts(data, [0, 1, 0, 0]) || starts(data, [116, 114, 117, 101])
              ? sfntProgram(data.slice()) ?? cffProgram(data) : cffProgram(data.slice()) ?? sfntProgram(data)) ?? { kind: 'None' };
          }
        }
      }
      if (program.kind === 'None') {
        const file = desc.get('FontFile'), stream = file === undefined ? null : asStream(doc, file);
        if (stream !== null) {
          const data = decoded(doc, stream);
          if (data !== null) {
            const font = Type1Font.parse(data);
            if (font !== null) program = { kind: 'Type1', font, matrix: Mat.fromSlice(font.fontMatrix) ?? Mat.scale(0.001, 0.001) };
            else program = cffProgram(data.slice()) ?? sfntProgram(data) ?? program;
          }
        }
      }
    }
    let type3: Type3 | null = null;
    if (is(subtype, 'Type3')) {
      const fmObject = get(doc, fdict, 'FontMatrix'), fmValues = fmObject === null ? null : nums(doc, fmObject);
      const fm = fmValues === null ? Mat.scale(0.001, 0.001) : Mat.fromSlice(fmValues) ?? Mat.scale(0.001, 0.001);
      const charProcs = new Map<string, ObjectId>(), cp = getDict(doc, fdict, 'CharProcs');
      if (cp !== null) for (const [key, value] of cp) if (value.kind === 'reference') charProcs.set(new TextDecoder().decode(Buffer.from(key, 'latin1')), [value.id[0], value.id[1]]);
      const resources = getDict(doc, fdict, 'Resources');
      type3 = { fontMatrix: fm, charProcs, resources: resources === null ? null : new Map(resources) };
    }
    const baseLower = lower(baseFont), isSymbolFace = baseLower.startsWith('symbol'), isDingbats = baseLower.includes('dingbat');
    const encodingNames = new Map<number, string>(); let hasBaseEncoding = false;
    const enc = get(doc, fdict, 'Encoding'); let cmap: CMap | null = null;
    if (composite) {
      if (enc?.kind === 'name') cmap = CMap.predefined(enc.value);
      else if (enc?.kind === 'stream') {
        const data = decoded(doc, enc.value); cmap = data === null ? CMap.identityH() : CMap.parse(data);
        // Original UseCMap Identity branch intentionally leaves uncovered-code behavior unchanged.
        const useCmap = get(doc, enc.value.dict, 'UseCMap');
        if (useCmap?.kind === 'name' && starts(useCmap.value, [73, 100, 101, 110, 116, 105, 116, 121]) && !cmap.identity) {
          // Codes not covered map to themselves, per the original parser's branch.
        }
        if (getInt(doc, enc.value.dict, 'WMode') === 1n) cmap.vertical = true;
      } else cmap = CMap.identityH();
    } else {
      let baseTable: ReturnType<typeof encodings.byName> = null;
      if (enc?.kind === 'name') { hasBaseEncoding = true; baseTable = encodings.byName(enc.value); }
      else if (enc?.kind === 'dictionary') { const base = getName(doc, enc.value, 'BaseEncoding'); if (base !== null) { hasBaseEncoding = true; baseTable = encodings.byName(base); } }
      const implicit = isSymbolFace && program.kind === 'None' ? encodings.SYMBOL : isDingbats && program.kind === 'None' ? encodings.ZAPF_DINGBATS
        : !symbolicFlag || program.kind === 'None' || program.kind === 'Fallback' ? encodings.STANDARD : null;
      const table = baseTable ?? implicit;
      if (table !== null) for (const [code, name] of table) encodingNames.set(code, name);
      if (enc?.kind === 'dictionary') {
        const diffs = get(doc, enc.value, 'Differences');
        if (diffs?.kind === 'array') {
          let code = 0n;
          for (const item of diffs.value) {
            const el = deref(doc, item);
            if (el.kind === 'integer') code = el.value;
            else if (el.kind === 'real') code = i64(Math.fround(el.value));
            else if (el.kind === 'name') { if (code >= 0n && code <= 255n) encodingNames.set(Number(code), new TextDecoder().decode(el.value)); code++; }
          }
        }
      }
    }
    const widths = new Map<number, number>(); let defaultWidth: number | null = null;
    if (composite) {
      const dd = descendant(doc, fdict);
      if (dd !== null) {
        defaultWidth = getNum(doc, dd, 'DW') ?? 1000;
        const w = get(doc, dd, 'W');
        if (w?.kind === 'array') {
          let i = 0;
          while (i < w.value.length) {
            const first = w.value[i], second = w.value[i + 1], third = w.value[i + 2];
            const c = first === undefined ? null : num(deref(doc, first)), o2 = second === undefined ? null : deref(doc, second);
            if (c !== null && o2?.kind === 'array') {
              for (let k = 0; k < o2.value.length; k++) { const wv = num(deref(doc, o2.value[k]!)); if (wv !== null) widths.set((u32(c) + k) >>> 0, wv); }
              i += 2;
            } else if (c !== null && o2 !== null) {
              const c2Value = num(o2), wv = third === undefined ? null : num(deref(doc, third));
              if (c2Value !== null && wv !== null) { const c1 = u32(Math.max(c, 0)), c2 = u32(Math.max(c2Value, 0)); if (c2 >= c1 && c2 - c1 < 65536) for (let cid = c1; cid <= c2; cid++) widths.set(cid, wv); }
              i += 3;
            } else break;
          }
        }
      }
    } else {
      const first = getInt(doc, fdict, 'FirstChar') ?? 0n, w = get(doc, fdict, 'Widths');
      if (w?.kind === 'array') {
        for (let k = 0; k < w.value.length; k++) { const wv = num(deref(doc, w.value[k]!)), code = first + BigInt(k); if (wv !== null && code >= 0n && code <= 255n) widths.set(Number(code), wv); }
        if (w.value.length > 0) defaultWidth = (desc === null ? null : getNum(doc, desc, 'MissingWidth')) ?? 0;
      }
      if (widths.size === 0) { const missing = desc === null ? null : getNum(doc, desc, 'MissingWidth'); if (missing !== null && missing > 0) defaultWidth = missing; }
    }
    const std14 = widths.size === 0 && !composite && type3 === null ? widthsFor(bytes(baseFont)) : null;
    let cidToGid: CidToGid = { kind: 'Identity' };
    if (composite) { const dd = descendant(doc, fdict), object = dd === null ? null : get(doc, dd, 'CIDToGIDMap'); if (object?.kind === 'stream') { const data = decoded(doc, object.value); if (data !== null) cidToGid = { kind: 'Map', data }; } }
    if (program.kind === 'None' && type3 === null) {
      const dd = composite ? descendant(doc, fdict) : null, si = dd === null ? null : getDict(doc, dd, 'CIDSystemInfo');
      const ordering = si === null ? null : get(doc, si, 'Ordering');
      const orderingCjk = ordering?.kind === 'string' && ['Japan1', 'GB1', 'CNS1', 'Korea1', 'KR'].some(n => is(ordering.value, n));
      const style = fallback.styleFor(baseFont, flags, null); if (orderingCjk) style.family = 'Cjk';
      const face = fallback.face(style);
      if (face !== null) { const f = ttfParser.Face.parse(face.data, 0), units = f?.unitsPerEm() ?? 0, upem = units > 0 ? units : 1000; program = { kind: 'Fallback', face, matrix: Mat.scale(1 / upem, 1 / upem) }; }
    }
    const unicodeObject = get(doc, fdict, 'ToUnicode'), unicodeData = unicodeObject?.kind === 'stream' ? decoded(doc, unicodeObject.value) : null;
    return new LoadedFont({ composite, type3, program, encodingNames, hasBaseEncoding, symbolic: symbolicFlag && enc === null,
      cmap, cidToGid, widths, defaultWidth, toUnicode: unicodeData === null ? new Map() : parseToUnicode(unicodeData), std14,
      vertical: cmap?.vertical ?? false, isDingbats, isSymbolFace });
  }
  decode(bytes: Uint8Array): [number, number, boolean][] {
    return this.cmap === null ? Array.from(bytes, b => [b, b, true]) : this.cmap.split(bytes).map(([code, n]) => [code, this.cmap?.cid(code) ?? code, n === 1]);
  }
  advance(code: number, cid: number): number {
    const key = this.composite ? cid : code, known = this.advanceCache.get(key); if (known !== undefined) return known;
    const a = this.advanceUncached(code, cid); this.advanceCache.set(key, a); return a;
  }
  private advanceUncached(code: number, cid: number): number {
    const key = this.composite ? cid : code;
    if (this.type3 !== null) return this.type3.fontMatrix.applyVec(this.widths.get(key) ?? 0, 0)[0];
    const width = this.widths.get(key); if (width !== undefined) return width / 1000;
    if (this.std14 !== null) { const ch = this.unicodeOf(code, cid), w = ch === null ? null : this.std14.width(ch); if (w !== null) return w / 1000; }
    if (this.defaultWidth !== null && (this.defaultWidth > 0 || this.widths.size > 0)) return this.defaultWidth / 1000;
    const advance = this.programAdvance(code, cid); if (advance !== null) return advance;
    return this.defaultWidth === null ? 0.5 : this.defaultWidth / 1000;
  }
  private unicodeOf(code: number, cid: number): string | null {
    const s = this.toUnicode.get(this.composite ? cid : code) ?? this.toUnicode.get(code);
    if (s !== undefined) return Array.from(s)[0] ?? null;
    if (!this.composite) { const n = this.encodingNames.get(code & 255); if (n !== undefined) return glyphNameToChar(bytes(n)); return code >= 32 && code <= 126 ? scalar(code) : null; }
    return this.cmap?.unicodeCodes ? scalar(code) : null;
  }
  type3GlyphName(code: number): string | null { return this.encodingNames.get(code & 255) ?? null; }
  private glyphName(code: number): string | null { return this.encodingNames.get(code & 255) ?? null; }
  glyph(code: number, cid: number): tinySkia.Path | null {
    const key = this.composite ? cid : code;
    if (this.cache.has(key)) return this.cache.get(key) ?? null;
    const built = this.buildGlyph(code, cid), path = built?.path?.transform(this.programMatrix().toTs()) ?? null;
    this.cache.set(key, path); return path;
  }
  private programMatrix(): Mat { return this.program.kind === 'None' ? Mat.scale(0.001, 0.001) : this.program.matrix; }
  hasProgram(): boolean { return this.program.kind !== 'None'; }
  private programAdvance(code: number, cid: number): number | null { const g = this.buildGlyph(code, cid); return g === null ? null : this.programMatrix().applyVec(g.advance, 0)[0]; }
  private buildGlyph(code: number, cid: number): GlyphPath | null {
    const p = this.program;
    switch (p.kind) {
      case 'None': return null;
      case 'Type1': { const name = this.type1GlyphName(p.font, code); return name === null ? null : p.font.glyph(name); }
      case 'Cff': {
        const table = ttfParser.cff.Table.parse(p.data); if (table === null) return null;
        let gid: ttfParser.GlyphId | null;
        if (this.composite) { const g = this.cidToGid.kind === 'Map' ? mapCid(this.cidToGid.data, cid) : cid, mapped = p.cidToGid === null ? g & 65535 : p.cidToGid.get(g & 65535); gid = mapped === undefined ? null : new ttfParser.GlyphId(mapped); }
        else gid = this.cffSimpleGid(table, p.names, code);
        return gid === null ? null : outlineCff(table, gid);
      }
      case 'Sfnt': {
        const face = ttfParser.Face.parse(p.data, 0); if (face === null) return null;
        let gid: ttfParser.GlyphId | null;
        if (this.composite) { const g = this.cidToGid.kind === 'Map' ? mapCid(this.cidToGid.data, cid) : cid, mapped = p.cidToGid === null ? g & 65535 : p.cidToGid.get(g & 65535); gid = mapped === undefined ? null : new ttfParser.GlyphId(mapped); }
        else gid = this.sfntSimpleGid(face, p.names, code, p.hasCmap, p.hasGlyf);
        return gid === null ? null : outlineFace(face, gid);
      }
      case 'Fallback': { const face = ttfParser.Face.parse(p.face.data, 0); if (face === null) return null; const gid = this.fallbackGid(face, code, cid); return gid === null ? null : outlineFace(face, gid); }
    }
  }
  private type1GlyphName(font: Type1Font, code: number): string | null {
    const c = code & 255, pdfName = this.glyphName(code), builtin = font.encoding.get(c) ?? null;
    const candidates = this.symbolic && !this.hasBaseEncoding ? [pdfName, builtin].filter(n => n !== null) : [pdfName, builtin].filter(n => n !== null);
    for (const cand of candidates) { if (font.hasGlyph(cand)) return cand; const ch = glyphNameToChar(bytes(cand)); if (ch !== null) { const name = this.type1NameForChar(font, ch); if (name !== null) return name; } }
    const standard = encodings.lookup(encodings.STANDARD, c); if (standard !== null && font.hasGlyph(standard)) return standard;
    return builtin;
  }
  private type1NameForChar(font: Type1Font, ch: string): string | null { for (const name of font.glyphNames()) if (glyphNameToChar(bytes(name)) === ch) return name; return null; }
  private cffSimpleGid(table: ttfParser.cff.Table, names: Map<string, number>, code: number): ttfParser.GlyphId | null {
    const c = code & 255;
    const byName = (name: string): ttfParser.GlyphId | null => { const known = names.get(name); return known === undefined ? table.glyphIndexByName(name) : new ttfParser.GlyphId(known); };
    const name = this.glyphName(code);
    if (name !== null) {
      const named = byName(name); if (named !== null) return named;
      const ch = glyphNameToChar(bytes(name));
      if (ch !== null) {
        const standard = aglName(ch), stdGid = standard === null ? null : byName(standard); if (stdGid !== null) return stdGid;
        const uni = byName(`uni${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`); if (uni !== null) return uni;
        for (const [n, g] of names) if (glyphNameToChar(bytes(n)) === ch) return new ttfParser.GlyphId(g);
      }
    }
    const builtin = table.glyphIndex(c); if (builtin !== null && builtin.value !== 0) return builtin;
    const standard = encodings.lookup(encodings.STANDARD, c); return standard === null ? null : byName(standard);
  }
  private sfntSimpleGid(face: ttfParser.Face, names: Map<string, number>, code: number, hasCmap: boolean, hasGlyf: boolean): ttfParser.GlyphId | null {
    const c = code & 255, cmap = face.tables().cmap;
    const symbolLookup = (value: number): ttfParser.GlyphId | null => {
      if (cmap === null) return null;
      for (const sub of cmap.subtables) if (sub.platformId === ttfParser.PlatformId.Windows && sub.encodingId === 0) for (const probe of [value, 0xf000 + value, 0xf100 + value, 0xf200 + value]) { const g = sub.glyphIndex(probe); if (g !== null && g.value !== 0) return g; }
      return null;
    };
    const macLookup = (value: number): ttfParser.GlyphId | null => { if (cmap === null) return null; for (const sub of cmap.subtables) if (sub.platformId === ttfParser.PlatformId.Macintosh) { const g = sub.glyphIndex(value); if (g !== null && g.value !== 0) return g; } return null; };
    const unicodeLookup = (ch: string): ttfParser.GlyphId | null => { if (cmap === null) return null; for (const sub of cmap.subtables) if (sub.isUnicode()) { const g = sub.glyphIndex(ch.codePointAt(0) ?? 0); if (g !== null && g.value !== 0) return g; } return null; };
    const name = this.glyphName(code), symbolicPath = this.symbolic || (!this.hasBaseEncoding && name === null);
    if (symbolicPath) { const symbol = symbolLookup(code); if (symbol !== null) return symbol; const mac = macLookup(code); if (mac !== null) return mac; }
    if (name !== null) {
      const ch = glyphNameToChar(bytes(name)); if (ch !== null) { const unicode = unicodeLookup(ch); if (unicode !== null) return unicode; const symbol = symbolLookup(ch.codePointAt(0) ?? 0); if (symbol !== null) return symbol; }
      const known = names.get(name), named = known === undefined ? face.glyphIndexByName(name) : new ttfParser.GlyphId(known);
      if (named !== null && named.value !== 0) return named;
      const direct = gidFromName(name); if (direct !== null) return new ttfParser.GlyphId(direct);
    }
    if (!symbolicPath) { const symbol = symbolLookup(code); if (symbol !== null) return symbol; const mac = macLookup(code); if (mac !== null) return mac; }
    const standard = encodings.lookup(encodings.STANDARD, c), ch = standard === null ? null : glyphNameToChar(bytes(standard));
    if (ch !== null) { const unicode = unicodeLookup(ch); if (unicode !== null) return unicode; }
    if (!hasCmap || face.tables().cmap === null) { void hasGlyf; return new ttfParser.GlyphId(code & 65535); }
    return null;
  }
  private fallbackGid(face: ttfParser.Face, code: number, cid: number): ttfParser.GlyphId | null {
    if (!this.composite && (this.isSymbolFace || this.isDingbats)) { const name = this.glyphName(code); if (name !== null) { const g = face.glyphIndexByName(name); if (g !== null) return g; } }
    if (!this.composite) { const name = this.glyphName(code); if (name !== null) { const ch = glyphNameToChar(bytes(name)); if (ch !== null) { const g = face.glyphIndex(ch); if (g !== null) return g; } const g = face.glyphIndexByName(name); if (g !== null) return g; } }
    const ch = this.unicodeOf(code, cid); return ch === null ? null : face.glyphIndex(ch);
  }
}
function mapCid(map: Uint8Array, cid: number): number { const i = cid * 2; return map[i] === undefined || map[i + 1] === undefined ? 0 : (map[i]! << 8) | map[i + 1]!; }
function gidFromName(name: string): number | null {
  for (const prefix of ['glyph', 'index', 'cid', 'g', 'G']) if (name.startsWith(prefix)) { const rest = name.slice(prefix.length); if (/^[0-9]+$/.test(rest)) { const value = BigInt(rest); return value <= 65535n ? Number(value) : null; } }
  return null;
}
function aglName(ch: string): string | null { for (const [, n] of [...encodings.STANDARD, ...encodings.WIN_ANSI]) if (glyphNameToChar(bytes(n)) === ch) return n; return null; }

export class FontCache {
  private readonly byId = new Map<string, LoadedFont>();
  private readonly byRepr = new Map<string, LoadedFont>();
  get(doc: PdfDocument, obj: PdfObject): LoadedFont | null {
    if (obj.kind === 'reference') {
      const key = `${obj.id[0]}:${obj.id[1]}`, known = this.byId.get(key); if (known !== undefined) return known;
      const d = asDict(doc, obj); if (d === null) return null;
      const font = LoadedFont.load(doc, d); this.byId.set(key, font); return font;
    }
    if (obj.kind === 'dictionary') {
      const key = formatDictionaryDebug(obj.value), known = this.byRepr.get(key); if (known !== undefined) return known;
      const font = LoadedFont.load(doc, obj.value); this.byRepr.set(key, font); return font;
    }
    return null;
  }
}
/** Original dead-code import guard; not used as a font/outline fallback. */
function _unused(_dictionary: PdfDictionary): Uint8Array | null { return null; }
