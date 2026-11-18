// Complete production docling-pdf 2.45.7 quality.rs (MIT).
import {nanmean, nanquantile, PageConfidence} from './confidence.mts';
import type {Region} from './layout/types.mts';
import type {TextCell} from './pdfium-backend/page.mts';
const WORD = '[\\p{Alphabetic}\\p{Mark}\\p{Decimal_Number}\\p{Connector_Punctuation}\\p{Join_Control}]';
const glyph = /GLYPH<[0-9A-Fa-f]+>/u, slashG = /(?:\/G\p{Decimal_Number}+){2,}/u;
const fragment = new RegExp(`(?<!${WORD})[A-Za-z](?:/[a-z]{1,3}\\.[a-z]{1,3}){2,}(?!${WORD})`, 'gu');
const slashNumber = new RegExp(`^(?:/${WORD}+\\p{White_Space}*){2,}`, 'u');
export function rateTextQuality(text: string): number {
  if (text.includes('\ufffd') || glyph.test(text) || slashG.test(text) || slashNumber.test(text)) return 0;
  const matches = [...text.matchAll(fragment)].length;
  return Math.max(1 - (matches >= 3 ? 0.1 * matches : 0), 0);
}
export function parseScore(cells: readonly TextCell[]): number | null {return nanquantile(cells.map(cell => rateTextQuality(cell.text)), 0.1);}
export function layoutScore(regions: readonly Region[], ocrMean: number | null): number | null {
  return regions.length === 0 ? 0 : nanmean(regions.map(region => region.score === 0 ? ocrMean ?? 1 : region.score));
}
export function ocrScore(confidences: readonly number[]): number | null {
  return confidences.length === 0 ? null : confidences.reduce((sum, confidence) => sum + confidence, 0) / confidences.length;
}
export function pageConfidence(parse: number | null, regions: readonly Region[], confidences: readonly number[]): PageConfidence {
  const ocr = ocrScore(confidences); return new PageConfidence(parse, layoutScore(regions, ocr), null, ocr);
}
