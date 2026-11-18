// Port of docling-pdf/src/font_style.rs (MIT; see THIRD_PARTY_NOTICES.md).
export interface FontStyle { weight: number; italic: boolean; known: boolean }
export const REGULAR_WEIGHT = 400;
export function weightClass(weight: number): number { return weight >= 700 ? 2 : weight >= 500 ? 1 : 0; }
const upright = (): FontStyle => ({ weight: 400, italic: false, known: false });
function weightToken(token: string): number | null {
  switch (token) {
    case 'thin': case 'hairline': return 100;
    case 'extralight': case 'ultralight': return 200;
    case 'light': return 300;
    case 'book': case 'normal': case 'plain': case 'regular': case 'roman': return 400;
    case 'medium': return 500;
    case 'demi': case 'semi': case 'semibold': case 'demibold': return 600;
    case 'bold': return 700;
    case 'extrabold': case 'ultrabold': return 800;
    case 'black': case 'fat': case 'heavy': case 'poster': case 'ultra': return 900;
    default: return null;
  }
}
function modifierWeight(modifier: string, next: string): number | null {
  if (modifier === 'semi' || modifier === 'demi') return next === 'bold' ? 600 : next === 'light' ? 350 : null;
  if (modifier === 'extra' || modifier === 'ultra') return next === 'bold' ? 800 : next === 'light' ? 200 : next === 'black' ? 900 : null;
  if (modifier === 'x') return next === 'bold' ? 800 : next === 'light' ? 200 : null;
  return null;
}
function partAbbreviation(part: string): readonly [number | null, boolean | null] | null {
  switch (part) {
    case 'b': case 'bd': return [700, null];
    case 'bi': case 'bdit': return [700, true];
    case 'blk': return [900, null];
    case 'i': case 'ita': case 'it': case 'obl': return [null, true];
    case 'lt': return [300, null];
    case 'md': return [500, null];
    case 'reg': case 'rg': case 'rom': return [400, null];
    case 'sb': return [600, null];
    default: return null;
  }
}
/** Original Unicode casing walk; short foundry names are not weight tokens. */
function camelTokens(part: string): string[] {
  const chars = Array.from(part), out: string[] = [];
  const upper = (c: string | undefined): boolean => c !== undefined && /\p{Uppercase}/u.test(c);
  const lower = (c: string | undefined): boolean => c !== undefined && /\p{Lowercase}/u.test(c);
  let i = 0;
  while (i < chars.length) {
    const c = chars[i]!;
    if (/^[0-9]$/.test(c)) { const start = i++; while (i < chars.length && /^[0-9]$/.test(chars[i]!)) ++i; out.push(chars.slice(start, i).join('')); }
    else if (upper(c)) {
      const start = i++; while (upper(chars[i])) ++i;
      if (lower(chars[i]) && i - start > 1) --i;
      while (lower(chars[i])) ++i;
      out.push(chars.slice(start, i).join('').toLowerCase());
    } else if (lower(c)) { const start = i++; while (lower(chars[i])) ++i; out.push(chars.slice(start, i).join('')); }
    else ++i;
  }
  return out;
}
export function parseFontStyle(fontName: string): FontStyle {
  let name = fontName.replace(/^\/+/, '');
  if (/^[A-Z]{6}\+./s.test(name)) name = name.slice(7);
  if (!name) return upright();
  let weight: number | null = null, italic: boolean | null = null;
  for (const part of name.split(/[-_,+ ]/)) {
    if (!part) continue;
    const abbreviation = partAbbreviation(part.toLowerCase());
    if (abbreviation) { weight = abbreviation[0] ?? weight; italic = abbreviation[1] ?? italic; continue; }
    const tokens = camelTokens(part);
    for (let i = 0; i < tokens.length;) {
      const token = tokens[i]!;
      const combined = i + 1 < tokens.length ? modifierWeight(token, tokens[i + 1]!) : null;
      if (combined !== null) { weight = combined; i += 2; continue; }
      const w = weightToken(token);
      if (w !== null) weight = w;
      else if (['italic', 'ital', 'inclined', 'kursiv', 'oblique', 'slanted'].includes(token)) italic = true;
      ++i;
    }
  }
  return weight === null && italic === null ? upright() : { weight: weight ?? 400, italic: italic ?? false, known: true };
}
