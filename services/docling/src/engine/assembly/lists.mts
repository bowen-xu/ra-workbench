// docling-pdf 2.45.7 assemble.rs:1337-1573 (MIT). Same first-match scanners.
import type {Box4, Node} from '../document.mts';
import {mdEscape, trimStart} from './text.mts';
const BULLETS = '\u2022\u2023\u25e6\u2043\u204c\u204d\u2219\u25aa\u25ab\u25cf\u25cb-*+•·‣⁃►▶▸➤➢✓✔✗✘';
const numeric = (character: string): boolean => /^\p{Number}$/u.test(character);
function digits(characters: readonly string[], from: number): number {let end = from; while (end < characters.length && numeric(characters[end]!)) end++; return end;}
function digitsThen(characters: readonly string[], from: number, close: string): number[] {const end = digits(characters, from); return end > from && characters[end] === close ? [end + 1] : [];}
function digitsDotLetter(characters: readonly string[], from: number, close: string): number[] {
  let index = digits(characters, from); if (index === from) return [];
  if (characters[index] === '.') index++;
  if (!/^[A-Za-z]$/u.test(characters[index] ?? '')) return [];
  index++; return characters[index] === close ? [index + 1] : [];
}
function classRunThen(characters: readonly string[], alphabet: string, close: string): number[] {
  let end = 0; while (end < characters.length && alphabet.includes(characters[end]!)) end++;
  return end > 0 && characters[end] === close ? [end + 1] : [];
}
function numberedLengths(characters: readonly string[]): number[][] {
  let index = digits(characters, 0), groups = 0;
  if (index > 0) while (characters[index] === '.' && digits(characters, index + 1) > index + 1) {index = digits(characters, index + 1); groups++;}
  const compound = groups === 0 ? [] : characters[index] === '.' ? [index + 1, index] : [index];
  const letterThen = (pattern: RegExp, close: string): number[] => pattern.test(characters[0] ?? '') && characters[1] === close ? [2] : [];
  return [compound, digitsDotLetter(characters, 0, '.'), digitsDotLetter(characters, 0, ')'), characters[0] === '(' ? digitsDotLetter(characters, 1, ')') : [],
    digitsThen(characters, 0, '.'), digitsThen(characters, 0, ')'), characters[0] === '(' ? digitsThen(characters, 1, ')') : [],
    characters[0] === '[' ? digitsThen(characters, 1, ']') : [], classRunThen(characters, 'ivxlcdm', '.'), classRunThen(characters, 'IVXLCDM', '.'),
    letterThen(/^[a-z]$/u, '.'), letterThen(/^[A-Z]$/u, '.'), letterThen(/^[a-z]$/u, ')'), letterThen(/^[A-Z]$/u, ')')];
}
export function splitListMarker(text: string): readonly [marker: string, text: string, enumerated: boolean] | null {
  const characters = Array.from(text), first = characters[0]; if (first === undefined) return null;
  const after = (length: number): string | null => /\p{White_Space}/u.test(characters[length] ?? '') && length + 1 < characters.length ? characters.slice(length + 1).join('') : null;
  if (BULLETS.includes(first)) {const rest = after(1); if (rest !== null) return [first, rest, false];}
  for (const lengths of numberedLengths(characters)) for (const length of lengths) {const rest = after(length); if (rest !== null) return [characters.slice(0, length).join(''), rest, true];}
  return null;
}
export function parseOrderedMarker(text: string): readonly [bigint, string] | null {
  const match = /^([0-9]+)\.(.*)$/su.exec(text); if (match === null) return null;
  const number = BigInt(match[1]!); if (number > 0xffff_ffff_ffff_ffffn) return null;
  return [number, trimStart(match[2]!)];
}
export function listItemNode(text: string, location: Box4, firstInList: boolean): Node {
  const stripped = trimStart(text.replace(/^[•◦▪·*]+/u, '')), split = splitListMarker(text) ?? splitListMarker(stripped);
  const node = (value: string, marker: string, ordered: boolean, number = 0n): Node => ({kind: 'listItem', ordered, number, firstInList, text: mdEscape(value), level: 0, marker, location: [...location], dclx: null, href: null, layer: null});
  if (split === null) return node(stripped, '·', false);
  const [marker, body, enumerated] = split;
  if (enumerated && marker.endsWith('.') && Array.from(marker.slice(0, -1)).length > 0 && Array.from(marker.slice(0, -1)).every(numeric)) return node(body, marker, true, parseOrderedMarker(marker)?.[0] ?? 0n);
  return node(enumerated ? `${marker} ${body}` : body, marker, false);
}
