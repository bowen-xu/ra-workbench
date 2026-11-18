// Complete production docling-pdf 2.45.7 dp_lines.rs:1-581 (MIT).
// Three-pass docling-parse contraction; not an ad-hoc character-gap substitute.
import type {Glyph, GlyphQuad} from './pdfium-backend/glyph.mts';
import type {TextCell} from './pdfium-backend/page.mts';
const LINE = {merge: 1, space: 0.33, blockSpaces: false}, WORD = {merge: 0.33, space: 2 * 0.33, blockSpaces: true};
type Factors = typeof LINE;
const blank = (text: string): boolean => /^\p{White_Space}*$/u.test(text);
const allSpace = (text: string): boolean => text !== '' && blank(text);
const min = (a: number, b: number): number => Number.isNaN(a) ? b : Number.isNaN(b) ? a : Math.min(a, b);
const max = (a: number, b: number): number => Number.isNaN(a) ? b : Number.isNaN(b) ? a : Math.max(a, b);
const distance = (dx: number, dy: number): number => Math.sqrt(dx * dx + dy * dy);
function isRtlCharacter(character: string): boolean {
  const code = character.codePointAt(0)!;
  return [[0x600, 0x6ff], [0x750, 0x77f], [0x8a0, 0x8ff], [0xfb50, 0xfdff], [0xfe70, 0xfeff], [0x590, 0x5ff], [0xfb1d, 0xfb4f], [0x700, 0x74f], [0x780, 0x7bf], [0x7c0, 0x7ff]].some(([lo, hi]) => code >= lo! && code <= hi!);
}
function isRightToLeft(text: string): boolean {return text !== '' && Array.from(text).every(isRtlCharacter);}
function isPunctOrSpace(text: string): boolean {
  const characters = Array.from(text); if (characters.length !== 1) return false;
  const character = characters[0]!;
  if (' \t\n\r\f\v.,;:!?()[]{}\'"`‘’“”-–—_/\\|@#%&*+=<>'.includes(character)) return true;
  const code = character.codePointAt(0)!;
  return [[0x2000, 0x206f], [0x3000, 0x303f], [0xfe50, 0xfe6f], [0xff00, 0xff0f], [0xff1a, 0xff1f], [0xff3b, 0xff5e]].some(([lo, hi]) => code >= lo! && code <= hi!);
}
function isLigature(text: string): boolean {return ['ff', 'fi', 'fl', 'ffi', 'ffl'].includes(text) || /[\ufb00-\ufb06]/u.test(text);}
class Cell {
  active = true; ligCarry = false; ltr: boolean; blank: boolean; lig: boolean; fb: boolean; characters: number;
  constructor(public text: string, public quad: GlyphQuad, public font: bigint, public bounds: [number, number, number, number]) {
    this.ltr = !isRightToLeft(text); this.blank = blank(text); this.lig = isLigature(text); this.fb = /[\ufb00-\ufb06]/u.test(text); this.characters = Array.from(text).length;
  }
  clone(): Cell {return Object.assign(new Cell(this.text, [...this.quad], this.font, [...this.bounds]), this, {quad: [...this.quad], bounds: [...this.bounds]});}
  length(): number {return distance(this.quad[2] - this.quad[0], this.quad[3] - this.quad[1]);}
  avgCharWidth(): number {return this.characters > 0 ? this.length() / this.characters : 0;}
  gap(other: Cell): number {return distance(this.quad[2] - other.quad[0], this.quad[3] - other.quad[1]);}
  adjacent(other: Cell, epsilon0: number, epsilon1: number): boolean {return this.gap(other) < epsilon0 && distance(this.quad[4] - other.quad[6], this.quad[5] - other.quad[7]) < epsilon1;}
  sameOrientation(other: Cell): boolean {return this.ltr === other.ltr || isPunctOrSpace(this.text) || isPunctOrSpace(other.text);}
  mergeWith(other: Cell, delta: number, euclidean: boolean): void {
    const gap = euclidean ? this.gap(other) : other.quad[0] - this.quad[2], space = delta < gap;
    if (!this.ltr || !other.ltr) {this.text = `${other.text}${space ? ' ' : ''}${this.text}`; this.ltr = false;}
    else {this.text += `${space ? ' ' : ''}${other.text}`; this.ltr = true;}
    this.quad[2] = other.quad[2]; this.quad[3] = other.quad[3]; this.quad[4] = other.quad[4]; this.quad[5] = other.quad[5];
    this.blank &&= other.blank; this.characters += other.characters + Number(space); this.fb ||= other.fb;
    this.lig = Buffer.byteLength(this.text, 'utf8') <= 3 ? isLigature(this.text) : this.fb;
    this.bounds = quadBounds(this.quad);
  }
}
function quadBounds(q: GlyphQuad): [number, number, number, number] {
  return [[q[0], q[2], q[4], q[6]].reduce(min), [q[0], q[2], q[4], q[6]].reduce(max), [q[1], q[3], q[5], q[7]].reduce(min), [q[1], q[3], q[5], q[7]].reduce(max)];
}
function gapOccupied(cells: readonly Cell[], i: number, j: number): boolean {
  const [al, ar, ab, at] = cells[i]!.bounds, [bl, br, bb, bt] = cells[j]!.bounds, [gl, gr] = ar <= bl ? [ar, bl] : [br, al];
  if (gr! - gl! < 0.5) return false;
  const bandBottom = min(ab, bb), bandTop = max(at, bt);
  return cells.some((cell, k) => {
    if (k === i || k === j || !cell.active || cell.blank) return false;
    const [cl, cr, cb, ct] = cell.bounds, overlap = max(min(ct, bandTop) - max(cb, bandBottom), 0);
    return overlap > 0.5 * max(ct - cb, Number.EPSILON) && min(cr, gr!) - max(cl, gl!) > 0.1;
  });
}
function applicable(a: Cell, b: Cell, parser: boolean, blockSpaces: boolean): boolean {
  if (!a.active || !b.active || blockSpaces && (allSpace(a.text) || allSpace(b.text))) return false;
  const lonePunct = (text: string): boolean => text !== ' ' && Array.from(text).length === 1 && isPunctOrSpace(text);
  const bridge = parser && (lonePunct(a.text) && !b.ltr || lonePunct(b.text) && !a.ltr), neutral = a.lig || b.lig || bridge;
  return !(a.font !== 0n && b.font !== 0n && a.font !== b.font && !neutral) && a.sameOrientation(b);
}
function passLtr(cells: Cell[], allowReverse: boolean, euclidean: boolean, factors: Factors): void {
  for (let i = 0; i < cells.length; i++) {
    if (!cells[i]!.active) continue;
    let j = i + 1;
    while (j < cells.length) {
      const a = cells[i]!, b = cells[j]!;
      if (!applicable(a, b, euclidean, factors.blockSpaces)) break;
      const ligature = a.lig || a.ligCarry || b.lig || b.ligCarry, d0 = a.avgCharWidth() * factors.merge, d1 = a.avgCharWidth() * factors.space, adjacent1 = d0 + Number(ligature);
      if (a.adjacent(b, d0, adjacent1) && !gapOccupied(cells, i, j)) {a.mergeWith(b.clone(), d1, euclidean); a.ligCarry = b.lig; b.active = false; j++;}
      else if (allowReverse && b.adjacent(a, d0, adjacent1) && !gapOccupied(cells, j, i)) {b.mergeWith(a.clone(), d1, euclidean); b.ligCarry = a.lig; a.active = false; break;}
      else break;
    }
  }
}
function passRtl(cells: Cell[], euclidean: boolean, factors: Factors): void {
  for (let i = cells.length - 1; i >= 0; i--) {
    const a = cells[i]!; if (!a.active || i === 0) continue;
    const j = i - 1, b = cells[j]!; if (!applicable(a, b, euclidean, factors.blockSpaces)) continue;
    const ligature = a.lig || a.ligCarry || b.lig || b.ligCarry, d0 = a.avgCharWidth() * factors.merge, d1 = a.avgCharWidth() * factors.space, adjacent1 = d0 + Number(ligature);
    if (b.adjacent(a, d0, adjacent1) && !gapOccupied(cells, j, i)) {b.mergeWith(a.clone(), d1, euclidean); b.ligCarry = a.lig; a.active = false;}
  }
}
function contract(input: Cell[], euclidean: boolean, factors: Factors): Cell[] {
  passLtr(input, false, euclidean, factors); let cells = input.filter(cell => cell.active);
  passRtl(cells, euclidean, factors); cells = cells.filter(cell => cell.active);
  passLtr(cells, true, euclidean, factors); return cells.filter(cell => cell.active);
}
function buildCells(glyphs: readonly Glyph[], euclidean: boolean): Cell[] {
  const cells: Cell[] = [];
  for (const glyph of glyphs) {
    if (!Number.isFinite(glyph.ll)) continue;
    const q: GlyphQuad = glyph.quad === null ? [glyph.ll, glyph.lb, glyph.lr, glyph.lb, glyph.lr, glyph.lt, glyph.ll, glyph.lt] : [...glyph.quad];
    if (glyph.ch === ' ' && Math.hypot(q[2] - q[0], q[3] - q[1]) < 0.5) continue;
    const last = cells.at(-1), near = (ax: number, ay: number, bx: number, by: number): boolean => Math.abs(ax - bx) < 0.5 && Math.abs(ay - by) < 0.5;
    if (last !== undefined && near(last.quad[0], last.quad[1], q[0], q[1]) && near(last.quad[2], last.quad[3], q[2], q[3])) {
      const offset = glyph.quad === null ? Math.abs(q[0] - last.quad[0]) : Math.hypot(q[0] - last.quad[0], q[1] - last.quad[1]);
      if (euclidean && offset > 0.1 && last.text.endsWith(glyph.ch)) continue;
      last.text += glyph.ch; last.ltr = !isRightToLeft(last.text); last.blank &&= /^\p{White_Space}$/u.test(glyph.ch); last.characters++;
      last.fb ||= /[\ufb00-\ufb06]/u.test(glyph.ch); last.lig = isLigature(last.text); continue;
    }
    cells.push(new Cell(glyph.ch, q, glyph.font, [min(glyph.ll, glyph.lr), max(glyph.ll, glyph.lr), min(glyph.lb, glyph.lt), max(glyph.lb, glyph.lt)]));
  }
  return cells;
}
export function lineAndWordCells(glyphs: readonly Glyph[], pageHeight: number, euclidean: boolean): readonly [TextCell[], TextCell[]] {
  const built = buildCells(glyphs, euclidean), wordRun = built.map(cell => cell.clone());
  const toTextCell = (cell: Cell): TextCell => {
    const [left, right, bottom, top] = quadBounds(cell.quad).map(Math.fround) as [number, number, number, number];
    return {text: cell.text, l: left, t: Math.fround(pageHeight - top), r: right, b: Math.fround(pageHeight - bottom)};
  };
  const lines = contract(built, euclidean, LINE).map(toTextCell), words = contract(wordRun, euclidean, WORD).filter(cell => !blank(cell.text)).map(toTextCell);
  return [lines, words];
}
export function lineCells(glyphs: readonly Glyph[], pageHeight: number, euclidean: boolean): TextCell[] {return lineAndWordCells(glyphs, pageHeight, euclidean)[0];}
export function wordCells(glyphs: readonly Glyph[], pageHeight: number, euclidean: boolean): TextCell[] {return lineAndWordCells(glyphs, pageHeight, euclidean)[1];}
