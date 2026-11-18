/** Full original numbering families/ambiguity/sequence algorithms, MIT. */
import {
  DEFAULT_FAMILY_ORDER, alphanumeric, asciiDigit, compressKeys, markerFamily,
  trim, trimStart, upper, white, type HeadingHierarchyOptions, type Marker,
} from './types.mts';

export function isRoman(token: string): boolean {
  if (token === '' || !/^[\x00-\x7f]+$/u.test(token)) return false;
  const value = token.replace(/[a-z]/g, character => character.toUpperCase());
  let index = 0, count = 0;
  while (value[index] === 'M' && count < 4) {index++; count++;}
  for (const [one, five, ten] of [['C', 'D', 'M'], ['X', 'L', 'C'], ['I', 'V', 'X']] as const) {
    if (value.startsWith(one + ten, index) || value.startsWith(one + five, index)) index += 2;
    else {
      if (value[index] === five) index++;
      let repeated = 0;
      while (value[index] === one && repeated < 3) {index++; repeated++;}
    }
  }
  return index === value.length;
}

export function startsWithWord(text: string, word: string): boolean {
  const head = text.slice(0, word.length).replace(/[A-Z]/g, character => character.toLowerCase());
  if (head !== word.replace(/[A-Z]/g, character => character.toLowerCase())) return false;
  const next = Array.from(text.slice(word.length))[0];
  return next === undefined || !alphanumeric(next);
}

export function classifyLetter(token: string): Marker | null {
  const characters = Array.from(token), isUpper = characters.every(upper);
  if (characters.length === 1) {
    const roman = 'IVXLCDMivxlcdm'.includes(characters[0]!);
    return {family: roman ? isUpper ? 'roman_u' : 'roman_l' : isUpper ? 'alpha_u' : 'alpha_l', depth: 1, token, ambiguous: roman};
  }
  return isRoman(token) ? {family: isUpper ? 'roman_u' : 'roman_l', depth: 1, token, ambiguous: false} : null;
}

export function separatorAt(rest: string): boolean {
  const [first, second] = Array.from(rest);
  return first === ')' || first === ']' || first !== undefined && [':', '-', '–', '—'].includes(first) && (second === undefined || white(second));
}

export function takeDotted(text: string): [number, string] | null {
  let rest = text, segments = 0;
  while (true) {
    const digits = rest.match(/^[0-9]+/u)?.[0].length ?? 0;
    if (digits === 0) break;
    segments++; rest = rest.slice(digits);
    if (rest.startsWith('.') && asciiDigit(rest[1] ?? '')) rest = rest.slice(1);
    else break;
  }
  return segments >= 2 ? [segments, rest] : null;
}

export function parseMarker(text: string): Marker | null {
  const value = trimStart(text); if (value === '') return null;
  for (const keyword of ['part', 'title', 'book']) if (startsWithWord(value, keyword)) return markerFamily('part');
  if (startsWithWord(value, 'chapter')) return markerFamily('chapter');
  for (const keyword of ['article', 'section', 'clause', 'schedule', 'annex', 'appendix', 'rule']) if (startsWithWord(value, keyword)) return markerFamily('article');
  if (value.startsWith('§') && asciiDigit(trimStart(value.replace(/^§+/u, ''))[0] ?? '')) return markerFamily('article');
  const body = value.startsWith('(') ? trimStart(value.slice(1)) : value, dotted = takeDotted(body);
  if (dotted !== null) {
    const [depth, rest] = dotted, next = Array.from(rest)[0];
    if (depth >= 2 && (next === undefined || ['.', ')', ']'].includes(next) || white(next) || separatorAt(rest))) return {family: 'dotted', depth, token: null, ambiguous: false};
  }
  const digits = body.match(/^[0-9]+/u)?.[0].length ?? 0;
  if (digits > 0) {
    const rest = trimStart(body.slice(digits));
    if (rest.startsWith('.') && !asciiDigit(rest[1] ?? '') || separatorAt(rest)) return markerFamily('arabic');
  }
  const letters = body.match(/^[A-Za-z]+/u)?.[0] ?? '';
  if (letters !== '') {const rest = trimStart(body.slice(letters.length)); if (rest.startsWith('.') || separatorAt(rest)) return classifyLetter(letters);}
  return null;
}

const parseU64 = (text: string): bigint | null => {
  if (!/^[0-9]+$/u.test(text)) return null;
  const value = BigInt(text); return value <= 0xffff_ffff_ffff_ffffn ? value : null;
};
export function bareArabic(text: string): bigint | null {
  const value = trim(text), digits = value.match(/^[0-9]+/u)?.[0].length ?? 0;
  if (digits === 0) return null;
  const rest = value.slice(digits), after = trimStart(rest);
  return rest.length > after.length && after !== '' ? parseU64(value.slice(0, digits)) : null;
}

export function resolveBareArabic(texts: readonly string[], markers: (Marker | null)[]): void {
  let sequence: number[] = [];
  for (const [index, text] of texts.entries()) {
    const marker = markers[index];
    if (marker !== null && marker !== undefined && marker.family !== 'arabic') continue;
    const value = trim(text), body = value.startsWith('(') ? trimStart(value.slice(1)) : value;
    const number = marker === null || marker === undefined ? bareArabic(text) : parseU64(body.match(/^[0-9]+/u)?.[0] ?? '');
    if (number === null) continue;
    if (number === 1n) sequence = [index];
    else if (sequence.length !== 0 && number === BigInt(sequence.length) + 1n) {
      sequence.push(index);
      for (const heading of sequence.slice(Math.max(0, sequence.length - 2))) if (markers[heading] === null) markers[heading] = markerFamily('arabic');
    } else sequence = [];
  }
}

export function resolveAmbiguous(markers: readonly (Marker | null)[]): void {
  const has = (family: string): boolean => markers.some(marker => marker !== null && !marker.ambiguous && marker.family === family);
  const upperRoman = has('roman_u'), upperAlpha = has('alpha_u'), lowerRoman = has('roman_l'), lowerAlpha = has('alpha_l');
  for (const marker of markers) {
    if (marker === null || !marker.ambiguous || marker.token === null) continue;
    const isUpper = Array.from(marker.token).every(upper), hasRoman = isUpper ? upperRoman : lowerRoman, hasAlpha = isUpper ? upperAlpha : lowerAlpha;
    const roman = hasRoman && !hasAlpha ? true : hasAlpha && !hasRoman ? false : marker.token === 'I' || marker.token === 'i';
    marker.family = roman ? isUpper ? 'roman_u' : 'roman_l' : isUpper ? 'alpha_u' : 'alpha_l'; marker.ambiguous = false;
  }
}

export function familyRank(family: string, order: readonly string[]): number {const rank = order.indexOf(family === 'dotted' ? 'arabic' : family); return rank < 0 ? order.length : rank;}
export function inferFromNumbering(texts: readonly string[], options: HeadingHierarchyOptions): Map<number, number> {
  const order = options.numberingSchemes ?? [...DEFAULT_FAMILY_ORDER], markers = texts.map(parseMarker);
  resolveAmbiguous(markers); resolveBareArabic(texts, markers);
  const keys = new Map<number, readonly number[]>();
  for (const [index, marker] of markers.entries()) if (marker !== null) keys.set(index, [familyRank(marker.family, order), marker.depth]);
  return compressKeys(keys);
}
