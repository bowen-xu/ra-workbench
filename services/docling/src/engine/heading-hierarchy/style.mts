/** Original glyph-vote, font-size clusters and style level inference (MIT). */
import {f32 as f} from '../document/f32.mts';
import {totalCompare} from '../ocr-det/geometry.mts';
import {compressKeys, upper, type GlyphStyle, type HeadingHierarchyOptions, type HeadingRef} from './types.mts';
interface HeadingStyle {size: number; weightCls: number; italic: boolean; caps: boolean;}
const ITALIC_RATIO = f(0.6);

function isAllCaps(text: string): boolean {const letters = Array.from(text).filter(character => /\p{Alphabetic}/u.test(character)); return letters.length >= 4 && letters.every(upper);}
function headingStyle(bbox: readonly [number, number, number, number], text: string, glyphs: readonly GlyphStyle[], options: HeadingHierarchyOptions): HeadingStyle | null {
  const [l, t, r, b] = bbox, heights: number[] = [], weights = [0, 0, 0];
  let styledChars = 0, italicChars = 0;
  for (const glyph of glyphs) if (glyph.l < r && glyph.r > l && glyph.t < b && glyph.b > t) {
    heights.push(glyph.height);
    if (options.useFontStyle && glyph.styled) {
      const cls = Math.min(glyph.weightCls, 2); weights[cls] = weights[cls]! + 1; styledChars++;
      if (glyph.italic) italicChars++;
    }
  }
  if (heights.length === 0) return null;
  heights.sort(totalCompare);
  const middle = Math.floor(heights.length / 2), size = heights.length % 2 === 1 ? heights[middle]! : f(f(heights[middle - 1]! + heights[middle]!) / 2);
  if (!options.useFontStyle) return {size, weightCls: 0, italic: false, caps: false};
  let weightCls = 0;
  for (let cls = 1; cls < 3; cls++) if (weights[cls]! >= weights[weightCls]!) weightCls = cls;
  return {size, weightCls, italic: styledChars > 0 && f(f(italicChars) / f(styledChars)) >= ITALIC_RATIO, caps: isAllCaps(text)};
}

function clusterSizes(sizes: number[], tolerance: number): [number, number][] {
  sizes.sort((a, b) => totalCompare(b, a));
  sizes = sizes.filter((size, index) => index === 0 || size !== sizes[index - 1]);
  const clusters: [number, number][] = [];
  let index = 0, previous: number | null = null;
  for (const size of sizes) {
    if (previous !== null && f(previous - size) > f(tolerance * previous)) index++;
    clusters.push([size, index]); previous = size;
  }
  return clusters;
}

export function inferFromStyle(headings: readonly HeadingRef[], glyphStyles: ReadonlyMap<number, readonly GlyphStyle[]>, options: HeadingHierarchyOptions): Map<number, number> {
  if (glyphStyles.size === 0) return new Map();
  const styles = new Map<number, HeadingStyle>();
  for (const [index, heading] of headings.entries()) {
    const glyphs = glyphStyles.get(heading.pageNo);
    if (glyphs === undefined || heading.bboxPoints === null) continue;
    const style = headingStyle(heading.bboxPoints, heading.text, glyphs, options); if (style !== null) styles.set(index, style);
  }
  if (styles.size === 0) return new Map();
  const clusters = clusterSizes([...styles.values()].map(style => style.size), options.styleSizeTolerance), keys = new Map<number, readonly number[]>();
  for (const [index, style] of styles) keys.set(index, [clusters.find(([size]) => size === style.size)?.[1] ?? 0, -style.weightCls, Number(style.italic), Number(!style.caps)]);
  return compressKeys(keys);
}
