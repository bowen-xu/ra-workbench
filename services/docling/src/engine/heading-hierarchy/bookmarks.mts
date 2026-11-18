/** Original Unicode matching/marker stripping and Ratcliff–Obershelp (MIT). */
import {f32 as f, f32Max, f32Min} from '../document/f32.mts';
import type {OutlineItem} from '../outline.mts';
import {startsWithWord} from './markers.mts';
import {alphanumeric, asciiDigit, compressKeys, trim, trimStart, white, type HeadingHierarchyOptions, type HeadingRef} from './types.mts';

function norm(text: string): string {
  const collapsed = text.split(/\p{White_Space}+/u).filter(Boolean).join(' ').toLowerCase(), characters = Array.from(collapsed);
  let first = 0, end = characters.length;
  while (first < end && !alphanumeric(characters[first]!)) first++;
  while (end > first && !alphanumeric(characters[end - 1]!)) end--;
  return characters.slice(first, end).join('');
}

/** The private TS offset is a UTF-16 boundary; every original consumed Unicode
 * prefix is advanced as a whole character, while ASCII counters stay exact. */
function leadingMarkerLength(text: string): number | null {
  for (const keyword of ['chapter', 'article', 'section', 'clause', 'schedule', 'annex', 'appendix', 'rule', 'part', 'title', 'book']) {
    if (!startsWithWord(text, keyword)) continue;
    let index = keyword.length;
    while (index < text.length && /[\t\n\v\f\r .:]/u.test(text[index]!)) index++;
    while (index < text.length && /[0-9ivxlcdmIVXLCDM]/u.test(text[index]!)) index++;
    return index;
  }
  if (text.startsWith('§')) {
    const rest = text.replace(/^§+/u, ''), after = trimStart(rest), number = after.match(/^[0-9.]+/u)?.[0].length ?? 0;
    if (number > 0) return text.length - rest.length + rest.length - after.length + number;
  }
  const paren = text.startsWith('(') ? 1 : 0, body = text.slice(paren), digits = body.match(/^[0-9]+/u)?.[0].length ?? 0;
  if (digits > 0) {
    let index = digits;
    while (body[index] === '.') {
      const run = body.slice(index + 1).match(/^[0-9]+/u)?.[0].length ?? 0;
      if (run === 0) break;
      index += 1 + run;
    }
    if ([')', '.', ']'].includes(body[index] ?? '')) index++;
    return paren + index;
  }
  const letters = body.match(/^[A-Za-z]+/u)?.[0].length ?? 0;
  if (letters >= 1 && letters <= 2) {
    if ([')', '.', ']'].includes(body[letters] ?? '')) return paren + letters + 1;
    if (/^[:\-–—]/u.test(trimStart(body.slice(letters)))) return paren + letters;
  }
  return null;
}

export function stripMarker(text: string): string {
  const value = trimStart(text), length = leadingMarkerLength(value);
  if (length === null) return text;
  const rest = Array.from(value.slice(length));
  let first = 0;
  while (first < rest.length && (white(rest[first]!) || ['.', ':', ')', '-', '–', '—'].includes(rest[first]!))) first++;
  return rest.slice(first).join('');
}

export function similarity(left: string, right: string): number {
  const a = Array.from(left), b = Array.from(right);
  if (a.length === 0 && b.length === 0) return 1;
  const positions = new Map<string, number[]>();
  for (const [index, character] of b.entries()) {const items = positions.get(character) ?? []; items.push(index); positions.set(character, items);}
  let matches = 0;
  const queue: [number, number, number, number][] = [[0, a.length, 0, b.length]];
  while (queue.length !== 0) {
    const current = queue.pop(); if (current === undefined) throw new Error('original nonempty matching queue');
    const [alo, ahi, blo, bhi] = current;
    let bestI = alo, bestJ = blo, bestSize = 0, lengths = new Map<number, number>();
    for (let i = alo; i < ahi; i++) {
      const next = new Map<number, number>();
      for (const j of positions.get(a[i]!) ?? []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const size = (j === 0 ? 0 : lengths.get(j - 1) ?? 0) + 1; next.set(j, size);
        if (size > bestSize) {bestI = i + 1 - size; bestJ = j + 1 - size; bestSize = size;}
      }
      lengths = next;
    }
    if (bestSize === 0) continue;
    matches += bestSize;
    if (bestI > alo && bestJ > blo) queue.push([alo, bestI, blo, bestJ]);
    if (bestI + bestSize < ahi && bestJ + bestSize < bhi) queue.push([bestI + bestSize, ahi, bestJ + bestSize, bhi]);
  }
  return f(f(2 * f(matches)) / f(a.length + b.length));
}

export function matchScore(candidate: string, title: string): number {
  const unique = (values: string[]): string[] => values.filter(value => value !== '').filter((value, index, all) => index === 0 || all[index - 1] !== value);
  const variantsA = unique([norm(candidate), norm(stripMarker(candidate))]), variantsB = unique([norm(title), norm(stripMarker(title))]);
  let best = 0;
  for (const a of variantsA) for (const b of variantsB) {
    best = f32Max(best, similarity(a, b));
    if (Array.from(a).length >= 4 && Array.from(b).length >= 4 && (a.includes(b) || b.includes(a))) best = f32Max(best, f(0.92));
  }
  return best;
}

export function inferFromBookmarks(candidates: readonly HeadingRef[], outline: readonly OutlineItem[], options: HeadingHierarchyOptions): Map<number, number> {
  const claimed = Array<boolean>(candidates.length).fill(false), matches = new Map<number, readonly number[]>();
  for (const bookmark of outline) {
    const title = trim(bookmark.title); if (title === '') continue;
    const threshold = bookmark.pageNo === null ? f32Min(f(options.bookmarkMatchThreshold + f(0.1)), 1) : options.bookmarkMatchThreshold;
    let best: [number, number, number] | null = null;
    for (const [index, candidate] of candidates.entries()) {
      if (claimed[index] || bookmark.pageNo !== null && candidate.pageNo !== 0 && candidate.pageNo !== bookmark.pageNo) continue;
      const score = matchScore(candidate.text, title); if (score < threshold) continue;
      const distance = candidate.bboxPoints === null || bookmark.yTop === null ? Infinity : Math.abs(f(candidate.bboxPoints[1] - bookmark.yTop));
      if (best === null || score > f(best[1] + f(1e-6)) || Math.abs(f(score - best[1])) <= f(1e-6) && distance < best[2]) best = [index, score, distance];
    }
    if (best !== null) {claimed[best[0]] = true; matches.set(best[0], [bookmark.level]);}
  }
  return compressKeys(matches);
}
