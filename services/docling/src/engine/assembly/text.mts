// Adapted from docling-pdf 2.45.7 assemble.rs:1575-1910,2244-2325 (MIT).
import type {Region} from '../layout/types.mts';
import type {LinkAnnot, PdfPage, TextCell} from '../pdfium-backend/page.mts';
import {area, claimsCells, inter} from './overlap.mts';
const f = Math.fround;
export const trimText = (text: string): string => text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
export const trimStart = (text: string): string => text.replace(/^\p{White_Space}+/u, '');
export const trimEnd = (text: string): string => text.replace(/\p{White_Space}+$/u, '');
const alnum = (character: string): boolean => /^[\p{Alphabetic}\p{Number}]$/u.test(character);
export function mdEscape(text: string): string {
  return text.replaceAll('_', '\\_').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
export function cleanText(text: string): string {
  const replaced = text.replaceAll('\u0002 ', '').replaceAll('\u00ad ', '').replace(/[\u0002\u00ad]/gu, '')
    .replace(/[\u2018\u2019\u201b\u201c\u201d\u201e\u201f]/gu, "'").replaceAll('\u201a', ',')
    .replace(/[\u2010-\u2015\u2212]/gu, '-').replaceAll('\u2044', '/').replaceAll('\u2022', '\u00b7').replaceAll('\u2026', '...');
  return fixArabicLamAlef(trimText(replaced.replace(/[\n\r\t]/gu, ' ')));
}
export function fixArabicLamAlef(text: string): string {
  const arabic = (character: string): boolean => character >= '\u0620' && character <= '\u064a';
  const characters = Array.from(text);
  if (!characters.some(arabic)) return text;
  const a: string[] = [];
  for (let i = 0; i < characters.length;) {
    const character = characters[i]!;
    if (['\u0622', '\u0623', '\u0625'].includes(character) && characters[i + 1] === '\u0644'
      && i > 0 && arabic(characters[i - 1]!) && characters[i - 1] !== '\u0644') {
      a.push('\u0644', character); i += 2;
    } else {a.push(character); i++;}
  }
  const output: string[] = [];
  a.forEach((character, i) => {
    if (i > 0 && (arabic(a[i - 1]!) && /^[A-Za-z]$/u.test(character) || /^[A-Za-z]$/u.test(a[i - 1]!) && arabic(character))) output.push(' ');
    output.push(character);
  });
  return output.join('');
}
export function cellsText(cells: readonly TextCell[]): string {
  const texts = cells.map(cell => trimText(cell.text)).filter(text => text !== '');
  const words = (text: string): string[] => text.split(/[^\p{Alphabetic}\p{Number}_]+/u).filter(word => word !== '');
  const allAlnum = (word: string | undefined): boolean => word !== undefined && Array.from(word).every(alnum);
  let output = '';
  for (let i = 0; i < texts.length; i++) {
    const text = texts[i]!;
    if (i > 0) {
      const previous = texts[i - 1]!, characters = Array.from(previous), end = characters.at(-1);
      const dash = end !== undefined && /^[-\u2010-\u2015\u2212]$/u.test(end);
      const attached = characters.length >= 2 && alnum(characters.at(-2)!);
      if (dash && attached) {
        if (allAlnum(words(previous).at(-1)) && allAlnum(words(text)[0])) output = Array.from(output).slice(0, -1).join('');
      } else output += ' ';
    }
    output += text;
  }
  return cleanText(output);
}
export function assignCells(regions: readonly Region[], cells: readonly TextCell[]): number[][] {
  const owned = regions.map((): number[] => []);
  cells.forEach((cell, ci) => {
    if (trimText(cell.text) === '') return;
    const ca = Math.max(area(cell.l, cell.t, cell.r, cell.b), 1);
    let best: readonly [number, number] | null = null;
    regions.forEach((region, i) => {
      if (!claimsCells(region)) return;
      const overlap = f(inter(region, cell.l, cell.t, cell.r, cell.b) / ca);
      if (overlap > f(0.2) && (best === null || overlap > best[1])) best = [i, overlap];
    });
    if (best !== null) owned[(best as readonly [number, number])[0]]!.push(ci);
  });
  return owned;
}
export function regionText(region: Region, cells: readonly TextCell[]): string {
  return cellsText(cells.filter(cell => f(inter(region, cell.l, cell.t, cell.r, cell.b) / Math.max(area(cell.l, cell.t, cell.r, cell.b), 1)) > f(0.5)));
}
export function regionTextsExclusive(regions: readonly Region[], cells: readonly TextCell[]): string[] {
  const owned = assignCells(regions, cells);
  return regions.map((region, i) => claimsCells(region) ? cellsText(owned[i]!.map(ci => cells[ci]!)) : regionText(region, cells));
}
export function normalizeUri(uri: string): string {
  const separator = uri.indexOf('://');
  if (separator !== -1) {const rest = uri.slice(separator + 3); if (rest !== '' && !/[/?#]/u.test(rest)) return `${uri}/`;}
  return uri;
}
export function regionHyperlink(region: Region, links: readonly LinkAnnot[]): string | null {
  if (links.length === 0) return null;
  const ownArea = area(region.l, region.t, region.r, region.b);
  if (ownArea <= 0) return null;
  const coverage = new Map<string, number>();
  for (const link of links) {
    const intersection = inter(region, link.l, link.t, link.r, link.b), covered = f(intersection / ownArea);
    coverage.set(link.uri, f((coverage.get(link.uri) ?? 0) + covered));
  }
  let best: readonly [string, number] | null = null;
  for (const [uri, covered] of coverage) if (best === null || covered > best[1]) best = [uri, covered];
  return best !== null && best[1] >= f(0.5) ? normalizeUri(best[0]) : null;
}
export function cellTextInRect(cell: TextCell, left: number, right: number): string {
  const centre = f(f(cell.l + cell.r) / 2), width = f(cell.r - cell.l);
  if (centre >= left && centre <= right && cell.l >= f(left - f(width * f(0.25))) && cell.r <= f(right + f(width * f(0.25)))) return trimText(cell.text);
  const characters = Array.from(cell.text), count = characters.length;
  if (count === 0 || cell.r <= cell.l) return '';
  const per = f(width / count), output: string[] = [];
  let token = '', start = 0;
  for (let i = 0; i <= count; i++) {
    const character = characters[i] ?? ' ';
    if (/\p{White_Space}/u.test(character)) {
      if (token !== '') {
        const middle = f(cell.l + f(f(start + f(f(i - start) / 2)) * per));
        if (middle >= left && middle <= right) output.push(token);
        token = '';
      }
    } else {if (token === '') start = i; token += character;}
  }
  return output.join(' ');
}
export function resolveLinkAnchors(page: PdfPage): [string, string][] {
  const output: [string, string][] = [], words = page.wordCells.length === 0 ? page.cells : page.wordCells;
  const round = (value: number): number => Math.sign(value) * Math.floor(Math.abs(value) + 0.5);
  for (const link of page.links) {
    const inside = words.filter(cell => {const cy = f(f(cell.t + cell.b) / 2); return cy >= link.t && cy <= link.b && Math.min(cell.r, link.r) > Math.max(cell.l, link.l);})
      .map(cell => ({cell, text: cellTextInRect(cell, link.l, link.r)})).filter(item => item.text !== '');
    const band = Math.max(1, ...inside.map(item => Math.abs(f(item.cell.b - item.cell.t))));
    inside.sort((a, b) => round(f(a.cell.t / band)) - round(f(b.cell.t / band)) || Math.trunc(f(a.cell.l * 10)) - Math.trunc(f(b.cell.l * 10)));
    const anchor = cleanText(inside.map(item => trimText(item.text)).filter(text => text !== '').join(' '));
    if (anchor === '') continue;
    const previous = output.at(-1); if (previous?.[0] === anchor && previous[1] === link.uri) continue;
    output.push([anchor, link.uri]);
  }
  return output;
}
