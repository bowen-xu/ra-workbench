// docling-pdf 2.45.7 pdfium_backend.rs:1082-1280 (MIT).
import type {TextCell} from './page.mts';
export type GlyphQuad = [number, number, number, number, number, number, number, number];
export interface Glyph {
  ch: string; l: number; b: number; r: number; t: number;
  ll: number; lb: number; lr: number; lt: number;
  font: bigint; quad: GlyphQuad | null;
}
export function glyphHeight(glyph: Glyph): number {
  return glyph.quad === null ? Math.fround(glyph.lt - glyph.lb)
    : Math.fround(Math.hypot(Math.fround(glyph.quad[6] - glyph.quad[0]), Math.fround(glyph.quad[7] - glyph.quad[1])));
}
export function toDisplayFrame([l, t, r, b]: readonly [number, number, number, number], rotation: number, width: number, height: number): [number, number, number, number] {
  const f = Math.fround;
  return rotation === 90 ? [f(height - b), l, f(height - t), r] : rotation === 180 ? [f(width - r), f(height - b), f(width - l), f(height - t)]
    : rotation === 270 ? [t, f(width - r), b, f(width - l)] : [l, t, r, b];
}
export function codeCellsFromGlyphs(glyphs: readonly Glyph[], pageHeight: number): TextCell[] {
  const f = Math.fround, cells: TextCell[] = [];
  let words: string[] = [], word = '', left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity, lineHeight = 0;
  let previous: Glyph | null = null, pendingSpace = false;
  const pushWord = (): void => {if (word !== '') {words.push(word); word = '';}};
  const pushLine = (): void => {
    if (words.length === 0) return;
    cells.push({text: words.join(' '), l: left, t: f(pageHeight - top), r: right, b: f(pageHeight - bottom)}); words = [];
  };
  const arabic = (character: string): boolean => character >= '\u0600' && character <= '\u06ff';
  for (const glyph of glyphs) {
    if (glyph.ch === ' ') {pendingSpace = true; continue;}
    const height = Math.max(Math.abs(f(glyph.t - glyph.b)), 1);
    let newWord = false, newLine = false;
    if (previous !== null) {
      const reset = arabic(glyph.ch) || arabic(previous.ch) ? glyph.l > previous.r : glyph.l < previous.r;
      newLine = f(previous.b - glyph.b) > f(height * f(0.5)) && reset || f(previous.b - glyph.b) > f(Math.max(lineHeight, height) * f(1.5));
      const gap = f(Math.max(lineHeight, height) * f(0.25));
      newWord = newLine || pendingSpace || f(glyph.l - previous.r) > gap;
    }
    pendingSpace = false;
    if (newLine) {pushWord(); pushLine(); left = Infinity; bottom = Infinity; right = -Infinity; top = -Infinity; lineHeight = 0;}
    else if (newWord) pushWord();
    word += glyph.ch; left = Math.min(left, glyph.l); bottom = Math.min(bottom, glyph.b); right = Math.max(right, glyph.r); top = Math.max(top, glyph.t); lineHeight = Math.max(lineHeight, height); previous = glyph;
  }
  pushWord(); pushLine(); return cells;
}
