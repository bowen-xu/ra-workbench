/** Original heading_hierarchy.rs options, glyphs and private stage records (MIT). */
import type {Box4} from '../document.mts';
export class HeadingHierarchyOptions {
  enabled = false;
  useBookmarks = true;
  useNumbering = true;
  useStyle = true;
  useFontStyle = true;
  styleSizeTolerance = Math.fround(0.05);
  maxLevel = 6;
  bookmarkMatchThreshold = Math.fround(0.8);
  numberingSchemes: string[] | null = null;
  static default(): HeadingHierarchyOptions {return new HeadingHierarchyOptions();}
  static enabled(on: boolean): HeadingHierarchyOptions {const options = new HeadingHierarchyOptions(); options.enabled = on; return options;}
}
export interface GlyphStyle {l: number; t: number; r: number; b: number; height: number; weightCls: number; italic: boolean; styled: boolean;}
export interface HeadingRef {nodeIdx: number; text: string; pageNo: number; bboxPoints: Box4 | null; isListItem: boolean;}
export interface HeadingStyle {size: number; weightCls: number; italic: boolean; caps: boolean;}
export interface Marker {family: string; depth: number; token: string | null; ambiguous: boolean;}
export const DEFAULT_FAMILY_ORDER = ['part', 'chapter', 'article', 'roman_u', 'arabic', 'alpha_u', 'alpha_l', 'roman_l'] as const;
export const trim = (text: string): string => text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
export const trimStart = (text: string): string => text.replace(/^\p{White_Space}+/u, '');
export const white = (character: string): boolean => /^\p{White_Space}$/u.test(character);
export const alphanumeric = (character: string): boolean => /^[\p{Alphabetic}\p{Number}]$/u.test(character);
export const alphabetical = (character: string): boolean => /^\p{Alphabetic}$/u.test(character);
export const upper = (character: string): boolean => /^\p{Uppercase}$/u.test(character);
export const asciiDigit = (character: string): boolean => /^[0-9]$/u.test(character);
export const markerFamily = (family: string): Marker => ({family, depth: 1, token: null, ambiguous: false});
/** Compress the distinct Rust sort keys present in a document into 1-based levels. */
export function compressKeys<K>(keys: Map<number, K>): Map<number, number> {
  const distinct = [...new Set(keys.values())].sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
  const levels = new Map(distinct.map((key, index) => [key, index + 1] as const));
  return new Map([...keys].map(([index, key]) => [index, levels.get(key)!] as const));
}
