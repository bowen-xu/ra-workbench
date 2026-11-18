// docling-pdf 2.45.7 assemble.rs:603-725,2328-2417 (MIT).
import type {Region} from '../layout/types.mts';
import type {TextCell} from '../pdfium-backend/page.mts';
import {area, inter} from './overlap.mts';
import {cleanText, regionText, trimText} from './text.mts';
const f = Math.fround;
const LANGUAGES = new Set('xml html xhtml json jsonc yaml yml toml ini c# csharp f# fsharp vb c c++ cpp java kotlin scala go golang rust swift javascript js typescript ts jsx tsx python py ruby rb php perl lua r dart bash sh shell powershell zsh batch cmd sql tsql plsql graphql dockerfile makefile css scss sass less markdown md tex latex diff proto razor cshtml xaml aspx http'.split(' '));
export function isCodeLanguage(text: string): boolean {
  const value = trimText(text); return value !== '' && !/\p{White_Space}/u.test(value) && Array.from(value).length <= 12
    && LANGUAGES.has(value.replace(/[A-Z]/g, character => character.toLowerCase()));
}
export function codeLanguageLabels(regions: readonly Region[], cells: readonly TextCell[]): boolean[] {
  return regions.map((region, i) => {
    if (['code', 'picture', 'table'].includes(region.label) || !isCodeLanguage(regionText(region, cells))) return false;
    const height = Math.max(Math.abs(f(region.b - region.t)), 1), window = Math.max(f(height * 4), 28);
    return regions.some((code, j) => {
      if (j === i || code.label !== 'code') return false;
      const gap = f(code.t - region.b), overlap = Math.max(f(Math.min(region.r, code.r) - Math.max(region.l, code.l)), 0);
      return gap > f(-height * 3) && gap < window && overlap > 0;
    });
  });
}
export function tightenCodePunct(text: string): string {
  return text.replaceAll(' .', '.').replaceAll(' ,', ',').replaceAll(' ;', ';').replaceAll(' )', ')').replaceAll(' (', '(');
}
export function codeRegionText(region: Region, cells: readonly TextCell[]): string {
  const inside = cells.filter(cell => f(inter(region, cell.l, cell.t, cell.r, cell.b) / Math.max(area(cell.l, cell.t, cell.r, cell.b), 1)) > f(0.5) && trimText(cell.text) !== '');
  if (inside.length === 0) return '';
  const band = inside.reduce((height, cell) => Math.max(height, Math.abs(f(cell.b - cell.t))), 1);
  const round = (value: number): number => Math.sign(value) * Math.floor(Math.abs(value) + 0.5), lineOf = (cell: TextCell): number => round(f(cell.t / band));
  inside.sort((a, b) => lineOf(a) - lineOf(b) || Math.trunc(f(a.l * 10)) - Math.trunc(f(b.l * 10)));
  let totalWidth = 0, characters = 0;
  for (const cell of inside) {const count = Array.from(trimText(cell.text)).length; if (count > 0) {totalWidth = f(totalWidth + Math.max(f(cell.r - cell.l), 0)); characters += count;}}
  const characterWidth = characters > 0 ? Math.max(f(totalWidth / f(characters)), 1) : 1, baseline = inside.reduce((left, cell) => Math.min(left, cell.l), Infinity);
  const lines: string[] = []; let current: number | null = null;
  for (const cell of inside) {
    const text = tightenCodePunct(cleanText(trimText(cell.text))), line = lineOf(cell);
    if (line === current) {if (lines.length !== 0) lines[lines.length - 1] += ` ${text}`; continue;}
    const indent = Math.max(round(f(f(cell.l - baseline) / characterWidth)), 0);
    lines.push(`${' '.repeat(indent)}${text}`); current = line;
  }
  return lines.join('\n');
}
