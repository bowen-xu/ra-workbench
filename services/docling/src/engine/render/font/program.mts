/** Original outline builders and embedded sfnt/CFF program discovery. */
import * as tinySkia from 'tiny-skia';
import * as ttfParser from './ttf-parser-compat.mts';
import { Mat } from '../geom.mts';
import { strip, stripSfnt } from './dotsection.mts';
import type { GlyphPath, Program } from './types.mts';

class Builder {
  readonly path = new tinySkia.PathBuilder();
  moveTo(x: number, y: number): void { this.path.moveTo(x, y); }
  lineTo(x: number, y: number): void { this.path.lineTo(x, y); }
  quadTo(x1: number, y1: number, x: number, y: number): void { this.path.quadTo(x1, y1, x, y); }
  curveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void { this.path.cubicTo(x1, y1, x2, y2, x, y); }
  close(): void { this.path.close(); }
}
export function outlineFace(face: ttfParser.Face, gid: ttfParser.GlyphId): GlyphPath | null {
  const b = new Builder();
  const bbox = face.outlineGlyph(gid, b);
  const advance = face.glyphHorAdvance(gid) ?? face.tables().cff?.glyphWidth(gid) ?? 0;
  if (bbox === null && gid.value >= face.numberOfGlyphs()) return null;
  return { path: b.path.finish(), advance };
}
export function outlineCff(table: ttfParser.cff.Table, gid: ttfParser.GlyphId): GlyphPath | null {
  const b = new Builder();
  const ok = table.outline(gid, b);
  const advance = table.glyphWidth(gid) ?? 0;
  if (!ok && gid.value >= table.numberOfGlyphs()) return null;
  return { path: b.path.finish(), advance };
}
function cffMatrix(m: ttfParser.cff.Matrix): Mat {
  const mat = Mat.new(m.sx, m.ky, m.kx, m.sy, m.tx, m.ty);
  return mat.isFinite() && Math.abs(mat.det()) > 1e-12 ? mat : Mat.scale(0.001, 0.001);
}
export function sfntProgram(data: Uint8Array): Program | null {
  stripSfnt(data);
  const face = ttfParser.Face.parse(data, 0); if (face === null) return null;
  const tables = face.tables(), hasGlyf = tables.glyf !== null, hasCmap = tables.cmap !== null;
  let matrix: Mat, map: Map<number, number> | null, names: Map<string, number>;
  if (tables.cff !== null && !hasGlyf) { matrix = cffMatrix(tables.cff.matrix()); map = cidMap(tables.cff); names = cffNames(tables.cff); }
  else { const upem = Math.max(face.unitsPerEm(), 1); matrix = Mat.scale(1 / upem, 1 / upem); map = null; names = new Map(); }
  return { kind: 'Sfnt', data, matrix, cidToGid: map, hasCmap, hasGlyf, names };
}
export function cffProgram(data: Uint8Array): Program | null {
  strip(data);
  const table = ttfParser.cff.Table.parse(data); if (table === null) return null;
  return { kind: 'Cff', data, matrix: cffMatrix(table.matrix()), cidToGid: cidMap(table), names: cffNames(table) };
}
function cffNames(table: ttfParser.cff.Table): Map<string, number> {
  const map = new Map<string, number>();
  if (table.glyphCid(new ttfParser.GlyphId(0)) !== null) return map;
  for (let g = 0; g < table.numberOfGlyphs(); g++) { const name = table.glyphName(new ttfParser.GlyphId(g)); if (name !== null && !map.has(name)) map.set(name, g); }
  return map;
}
function cidMap(table: ttfParser.cff.Table): Map<number, number> | null {
  const n = table.numberOfGlyphs();
  if (table.glyphCid(new ttfParser.GlyphId(0)) === null) return null;
  const map = new Map<number, number>();
  for (let g = 0; g < n; g++) { const cid = table.glyphCid(new ttfParser.GlyphId(g)); if (cid !== null && !map.has(cid)) map.set(cid, g); }
  return map;
}
