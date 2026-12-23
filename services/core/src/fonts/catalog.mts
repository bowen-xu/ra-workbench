import type {BundledFontManifestEntry, FontFaceAsset, FontFaceFormat, FontFaceStyle} from './types.mts';

export const CJK_FALLBACK_STACK = "'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Source Han Sans SC', sans-serif";

const GENERIC_CSS_FAMILIES = new Set([
  'sans-serif',
  'serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
  'ui-rounded',
  'math',
  'emoji',
  'fangsong',
  'inherit',
  'initial',
  'unset',
]);

/** Built-in baseline matching `apps/web/public/resources/fonts/manifest.json`. */
export const BUNDLED_FONT_MANIFEST: readonly BundledFontManifestEntry[] = [
  {
    family: 'Carlito',
    displayName: 'Carlito',
    category: 'sans',
    cssStack: "'Carlito', 'Calibri', 'Arimo', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'ResearchAssistantSans', sans-serif",
    aliases: ['Calibri'],
    embeddableInSvg: true,
    faces: [
      {file: 'Carlito-Regular.ttf', weight: 400, style: 'normal', format: 'truetype', assetPath: '/resources/fonts/Carlito-Regular.ttf'},
      {file: 'Carlito-Bold.ttf', weight: 700, style: 'normal', format: 'truetype', assetPath: '/resources/fonts/Carlito-Bold.ttf'},
      {file: 'Carlito-Italic.ttf', weight: 400, style: 'italic', format: 'truetype', assetPath: '/resources/fonts/Carlito-Italic.ttf'},
      {file: 'Carlito-BoldItalic.ttf', weight: 700, style: 'italic', format: 'truetype', assetPath: '/resources/fonts/Carlito-BoldItalic.ttf'},
    ],
  },
  {
    family: 'Arimo',
    displayName: 'Arimo',
    category: 'sans',
    cssStack: "'Arimo', 'Arial', 'Liberation Sans', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'ResearchAssistantSans', sans-serif",
    aliases: ['Arial', 'Liberation Sans'],
    embeddableInSvg: true,
    faces: [
      {file: 'Arimo-Regular.ttf', weight: 400, style: 'normal', format: 'truetype', assetPath: '/resources/fonts/Arimo-Regular.ttf'},
      {file: 'Arimo-Bold.ttf', weight: 700, style: 'normal', format: 'truetype', assetPath: '/resources/fonts/Arimo-Bold.ttf'},
      {file: 'Arimo-Italic.ttf', weight: 400, style: 'italic', format: 'truetype', assetPath: '/resources/fonts/Arimo-Italic.ttf'},
      {file: 'Arimo-BoldItalic.ttf', weight: 700, style: 'italic', format: 'truetype', assetPath: '/resources/fonts/Arimo-BoldItalic.ttf'},
    ],
  },
  {
    family: 'Inter',
    displayName: 'Inter',
    category: 'sans',
    cssStack: "'Inter', 'Inter UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'ResearchAssistantSans', sans-serif",
    aliases: ['Inter UI'],
    embeddableInSvg: true,
    faces: [
      {file: 'Inter-Regular.otf', weight: 400, style: 'normal', format: 'opentype', assetPath: '/resources/fonts/Inter-Regular.otf'},
      {file: 'Inter-Bold.otf', weight: 700, style: 'normal', format: 'opentype', assetPath: '/resources/fonts/Inter-Bold.otf'},
      {file: 'Inter-Italic.otf', weight: 400, style: 'italic', format: 'opentype', assetPath: '/resources/fonts/Inter-Italic.otf'},
      {file: 'Inter-BoldItalic.otf', weight: 700, style: 'italic', format: 'opentype', assetPath: '/resources/fonts/Inter-BoldItalic.otf'},
    ],
  },
  {
    family: 'Roboto',
    displayName: 'Roboto',
    category: 'sans',
    cssStack: "'Roboto', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'ResearchAssistantSans', sans-serif",
    aliases: [],
    embeddableInSvg: true,
    faces: [
      {file: 'Roboto-Regular.otf', weight: 400, style: 'normal', format: 'opentype', assetPath: '/resources/fonts/Roboto-Regular.otf'},
      {file: 'Roboto-Bold.otf', weight: 700, style: 'normal', format: 'opentype', assetPath: '/resources/fonts/Roboto-Bold.otf'},
      {file: 'Roboto-Italic.otf', weight: 400, style: 'italic', format: 'opentype', assetPath: '/resources/fonts/Roboto-Italic.otf'},
      {file: 'Roboto-BoldItalic.otf', weight: 700, style: 'italic', format: 'opentype', assetPath: '/resources/fonts/Roboto-BoldItalic.otf'},
    ],
  },
  {
    family: 'Source Sans Pro',
    displayName: 'Source Sans Pro',
    category: 'sans',
    cssStack: "'Source Sans Pro', 'Source Sans', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'ResearchAssistantSans', sans-serif",
    aliases: ['Source Sans', 'SourceSansPro'],
    embeddableInSvg: true,
    faces: [
      {file: 'SourceSansPro-Regular.otf', weight: 400, style: 'normal', format: 'opentype', assetPath: '/resources/fonts/SourceSansPro-Regular.otf'},
      {file: 'SourceSansPro-Bold.otf', weight: 700, style: 'normal', format: 'opentype', assetPath: '/resources/fonts/SourceSansPro-Bold.otf'},
      {file: 'SourceSansPro-BoldIt.otf', weight: 700, style: 'italic', format: 'opentype', assetPath: '/resources/fonts/SourceSansPro-BoldIt.otf'},
    ],
  },
  {
    family: 'DejaVu Sans',
    displayName: 'DejaVu Sans',
    category: 'sans',
    cssStack: "'DejaVu Sans', 'Verdana', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'ResearchAssistantSans', sans-serif",
    aliases: ['DejaVuSans', 'Verdana'],
    embeddableInSvg: true,
    faces: [
      {file: 'DejaVuSans.ttf', weight: 400, style: 'normal', format: 'truetype', assetPath: '/resources/fonts/DejaVuSans.ttf'},
      {file: 'DejaVuSans-Bold.ttf', weight: 700, style: 'normal', format: 'truetype', assetPath: '/resources/fonts/DejaVuSans-Bold.ttf'},
      {file: 'DejaVuSans-Oblique.ttf', weight: 400, style: 'italic', format: 'truetype', assetPath: '/resources/fonts/DejaVuSans-Oblique.ttf'},
    ],
  },
  {
    family: 'TeX Gyre Heros',
    displayName: 'TeX Gyre Heros',
    category: 'sans',
    cssStack: "'TeX Gyre Heros', 'Helvetica', 'Helvetica Neue', 'Nimbus Sans', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'ResearchAssistantSans', sans-serif",
    aliases: ['TeXGyreHeros', 'Helvetica', 'Helvetica Neue', 'Nimbus Sans'],
    embeddableInSvg: true,
    faces: [
      {file: 'texgyreheros-regular.otf', weight: 400, style: 'normal', format: 'opentype', assetPath: '/resources/fonts/texgyreheros-regular.otf'},
      {file: 'texgyreheros-bold.otf', weight: 700, style: 'normal', format: 'opentype', assetPath: '/resources/fonts/texgyreheros-bold.otf'},
      {file: 'texgyreheros-italic.otf', weight: 400, style: 'italic', format: 'opentype', assetPath: '/resources/fonts/texgyreheros-italic.otf'},
      {file: 'texgyreheros-bolditalic.otf', weight: 700, style: 'italic', format: 'opentype', assetPath: '/resources/fonts/texgyreheros-bolditalic.otf'},
    ],
  },
  {
    family: 'Latin Modern Sans',
    displayName: 'Latin Modern Sans',
    category: 'sans',
    cssStack: "'Latin Modern Sans', 'LM Sans 10', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'ResearchAssistantSans', sans-serif",
    aliases: ['LM Sans 10', 'lmsans10', 'cmss10'],
    embeddableInSvg: true,
    faces: [
      {file: 'lmsans10-regular.otf', weight: 400, style: 'normal', format: 'opentype', assetPath: '/resources/fonts/lmsans10-regular.otf'},
      {file: 'lmsans10-bold.otf', weight: 700, style: 'normal', format: 'opentype', assetPath: '/resources/fonts/lmsans10-bold.otf'},
      {file: 'lmsans10-oblique.otf', weight: 400, style: 'italic', format: 'opentype', assetPath: '/resources/fonts/lmsans10-oblique.otf'},
      {file: 'lmsans10-boldoblique.otf', weight: 700, style: 'italic', format: 'opentype', assetPath: '/resources/fonts/lmsans10-boldoblique.otf'},
    ],
  },
  {
    family: 'Tinos',
    displayName: 'Tinos',
    category: 'serif',
    cssStack: "'Tinos', 'Times New Roman', 'Liberation Serif', 'Songti SC', 'SimSun', 'Noto Serif CJK SC', 'ResearchAssistantSans', serif",
    aliases: ['Times New Roman', 'Liberation Serif'],
    embeddableInSvg: true,
    faces: [
      {file: 'Tinos-Regular.ttf', weight: 400, style: 'normal', format: 'truetype', assetPath: '/resources/fonts/Tinos-Regular.ttf'},
      {file: 'Tinos-Bold.ttf', weight: 700, style: 'normal', format: 'truetype', assetPath: '/resources/fonts/Tinos-Bold.ttf'},
      {file: 'Tinos-Italic.ttf', weight: 400, style: 'italic', format: 'truetype', assetPath: '/resources/fonts/Tinos-Italic.ttf'},
      {file: 'Tinos-BoldItalic.ttf', weight: 700, style: 'italic', format: 'truetype', assetPath: '/resources/fonts/Tinos-BoldItalic.ttf'},
    ],
  },
  {
    family: 'TeX Gyre Termes',
    displayName: 'TeX Gyre Termes',
    category: 'serif',
    cssStack: "'TeX Gyre Termes', 'Times', 'Nimbus Roman', 'Songti SC', 'SimSun', 'Noto Serif CJK SC', 'ResearchAssistantSans', serif",
    aliases: ['TeXGyreTermes', 'Times', 'Nimbus Roman'],
    embeddableInSvg: true,
    faces: [
      {file: 'texgyretermes-regular.otf', weight: 400, style: 'normal', format: 'opentype', assetPath: '/resources/fonts/texgyretermes-regular.otf'},
      {file: 'texgyretermes-bold.otf', weight: 700, style: 'normal', format: 'opentype', assetPath: '/resources/fonts/texgyretermes-bold.otf'},
      {file: 'texgyretermes-italic.otf', weight: 400, style: 'italic', format: 'opentype', assetPath: '/resources/fonts/texgyretermes-italic.otf'},
      {file: 'texgyretermes-bolditalic.otf', weight: 700, style: 'italic', format: 'opentype', assetPath: '/resources/fonts/texgyretermes-bolditalic.otf'},
    ],
  },
  {
    family: 'Latin Modern Roman',
    displayName: 'Latin Modern Roman',
    category: 'serif',
    cssStack: "'Latin Modern Roman', 'LM Roman 10', 'Computer Modern', 'CMU Serif', 'Songti SC', 'SimSun', 'Noto Serif CJK SC', 'ResearchAssistantSans', serif",
    aliases: ['LM Roman 10', 'lmroman10', 'Computer Modern', 'CMU Serif', 'cmr10'],
    embeddableInSvg: true,
    faces: [
      {file: 'lmroman10-regular.otf', weight: 400, style: 'normal', format: 'opentype', assetPath: '/resources/fonts/lmroman10-regular.otf'},
      {file: 'lmroman10-bold.otf', weight: 700, style: 'normal', format: 'opentype', assetPath: '/resources/fonts/lmroman10-bold.otf'},
      {file: 'lmroman10-italic.otf', weight: 400, style: 'italic', format: 'opentype', assetPath: '/resources/fonts/lmroman10-italic.otf'},
      {file: 'lmroman10-bolditalic.otf', weight: 700, style: 'italic', format: 'opentype', assetPath: '/resources/fonts/lmroman10-bolditalic.otf'},
    ],
  },
  {
    family: 'Inconsolata',
    displayName: 'Inconsolata',
    category: 'mono',
    cssStack: "'Inconsolata', 'Consolas', 'Courier New', 'Liberation Mono', 'PingFang SC', 'Microsoft YaHei', 'ResearchAssistantSans', monospace",
    aliases: ['Inconsolata Bold', 'Consolas', 'Courier New', 'Liberation Mono'],
    embeddableInSvg: true,
    faces: [
      {file: 'Inconsolata-Regular.ttf', weight: 400, style: 'normal', format: 'truetype', assetPath: '/resources/fonts/Inconsolata-Regular.ttf'},
      {file: 'Inconsolata-Bold.ttf', weight: 700, style: 'normal', format: 'truetype', assetPath: '/resources/fonts/Inconsolata-Bold.ttf'},
    ],
  },
  {
    family: 'STIX Two Math',
    displayName: 'STIX Two Math',
    category: 'math',
    cssStack: "'STIX Two Math', 'STIX General', 'Cambria Math', 'Latin Modern Math', serif",
    aliases: ['STIXTwoMath', 'STIX General', 'Cambria Math', 'Latin Modern Math'],
    embeddableInSvg: true,
    faces: [
      {file: 'STIXTwoMath-Regular.ttf', weight: 400, style: 'normal', format: 'truetype', assetPath: '/resources/fonts/STIXTwoMath-Regular.ttf'},
    ],
  },
  {
    family: 'ResearchAssistantSans',
    displayName: 'ResearchAssistantSans (Noto Sans SC)',
    category: 'cjk',
    cssStack: "'ResearchAssistantSans', 'Noto Sans SC', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif",
    aliases: ['Noto Sans SC', 'Noto Sans CJK SC', 'Research Assistant Sans', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Source Han Sans SC', 'WenQuanYi Micro Hei', 'SimHei'],
    embeddableInSvg: false,
    faces: [
      {file: 'ResearchAssistantSans-Regular.ttf', weight: 400, style: 'normal', format: 'truetype', assetPath: '/resources/note-pdf-fonts/ResearchAssistantSans-Regular.ttf'},
      {file: 'ResearchAssistantSans-Bold.ttf', weight: 700, style: 'normal', format: 'truetype', assetPath: '/resources/note-pdf-fonts/ResearchAssistantSans-Bold.ttf'},
    ],
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isFontFaceStyle(value: unknown): value is FontFaceStyle {
  return value === 'normal' || value === 'italic';
}

function isFontFaceFormat(value: unknown): value is FontFaceFormat {
  return value === 'truetype' || value === 'opentype' || value === 'woff' || value === 'woff2';
}

function isFontCategory(value: unknown): value is Exclude<BundledFontManifestEntry['category'], 'system'> {
  return value === 'sans' || value === 'serif' || value === 'mono' || value === 'math' || value === 'cjk';
}

export function decodeFontManifest(raw: unknown): readonly BundledFontManifestEntry[] | null {
  if (!isRecord(raw) || raw.schemaVersion !== 1 || !Array.isArray(raw.families)) return null;
  const entries: BundledFontManifestEntry[] = [];
  for (const item of raw.families) {
    if (!isRecord(item)) return null;
    if (
      typeof item.family !== 'string'
      || typeof item.displayName !== 'string'
      || !isFontCategory(item.category)
      || typeof item.cssStack !== 'string'
      || !Array.isArray(item.aliases)
      || !item.aliases.every(alias => typeof alias === 'string')
      || typeof item.embeddableInSvg !== 'boolean'
      || !Array.isArray(item.faces)
    ) {
      return null;
    }
    const faces: FontFaceAsset[] = [];
    for (const face of item.faces) {
      if (
        !isRecord(face)
        || typeof face.file !== 'string'
        || typeof face.weight !== 'number'
        || !Number.isFinite(face.weight)
        || !isFontFaceStyle(face.style)
        || !isFontFaceFormat(face.format)
        || typeof face.assetPath !== 'string'
      ) {
        return null;
      }
      faces.push({
        file: face.file,
        weight: face.weight,
        style: face.style,
        format: face.format,
        assetPath: face.assetPath,
      });
    }
    entries.push({
      family: item.family,
      displayName: item.displayName,
      category: item.category,
      cssStack: item.cssStack,
      aliases: item.aliases,
      embeddableInSvg: item.embeddableInSvg,
      faces,
    });
  }
  return entries;
}

function escapeCssSingleQuoted(value: string): string {
  return value.replace(/\\/gu, '\\\\').replace(/'/gu, "\\'");
}

export function decodeXmlEntities(value: string): string {
  return value
    .replace(/&quot;|&#34;|&#x22;/giu, '"')
    .replace(/&apos;|&#39;|&#x27;/giu, "'")
    .replace(/&amp;/giu, '&');
}

function unquoteFontToken(token: string): string {
  const trimmed = token.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === "'" && last === "'") || (first === '"' && last === '"')) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

function normalizeLookupKey(name: string): string {
  return name.trim().replace(/\s+/gu, ' ').toLowerCase();
}

function buildLookupMap(entries: readonly BundledFontManifestEntry[]): ReadonlyMap<string, BundledFontManifestEntry> {
  const map = new Map<string, BundledFontManifestEntry>();
  for (const entry of entries) {
    map.set(normalizeLookupKey(entry.family), entry);
    for (const alias of entry.aliases) {
      const key = normalizeLookupKey(alias);
      if (!map.has(key)) map.set(key, entry);
    }
  }
  return map;
}

const FACE_STYLE_SUFFIX_RE = /[-_\s]+(?:regular|bolditalic|boldoblique|boldit|bold|italic|oblique|medium|semibold|light|thin|black|book|roman)$/iu;

function stripKnownPrefix(rawToken: string, lookup: ReadonlyMap<string, BundledFontManifestEntry>): string {
  const cleaned = unquoteFontToken(rawToken);
  if (cleaned.length === 0) return '';
  if (lookup.has(normalizeLookupKey(cleaned))) return cleaned;
  // Normalize PDF subset prefixes (e.g. `ABCDEF+Carlito`), `<Tag>Source-<Family>` prefixes,
  // and trailing face style/weight suffixes (e.g. `-Regular`, `-bold`) only when the
  // stripped base resolves to a registered bundled family or alias.
  const withoutPrefixes = [
    cleaned,
    cleaned.replace(/^[A-Z]{6}\+/u, ''),
    cleaned.replace(/^[A-Za-z][A-Za-z0-9]*Source[-_]/u, ''),
    cleaned.replace(/^[A-Z]{6}\+[A-Za-z][A-Za-z0-9]*Source[-_]/u, ''),
  ];
  for (const base of withoutPrefixes) {
    if (base !== cleaned && lookup.has(normalizeLookupKey(base))) {
      return base;
    }
    const withoutFace = base.replace(FACE_STYLE_SUFFIX_RE, '').trim();
    if (withoutFace.length > 0 && withoutFace !== base && lookup.has(normalizeLookupKey(withoutFace))) {
      return withoutFace;
    }
  }
  return cleaned;
}

export function resolveBundledFont(
  nameOrAlias: string,
  entries: readonly BundledFontManifestEntry[] = BUNDLED_FONT_MANIFEST,
): BundledFontManifestEntry | undefined {
  const lookup = buildLookupMap(entries);
  const stripped = stripKnownPrefix(nameOrAlias, lookup);
  if (stripped.length === 0) return undefined;
  return lookup.get(normalizeLookupKey(stripped));
}

export function splitCssFontList(rawValue: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < rawValue.length; i += 1) {
    const ch = rawValue[i]!;
    if (quote !== null) {
      current += ch;
      if (ch === quote && rawValue[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ',') {
      const trimmed = current.trim();
      if (trimmed.length > 0) tokens.push(trimmed);
      current = '';
      continue;
    }
    current += ch;
  }
  const tail = current.trim();
  if (tail.length > 0) tokens.push(tail);
  return tokens;
}

function formatCssFontToken(name: string): string {
  const cleaned = unquoteFontToken(name);
  if (GENERIC_CSS_FAMILIES.has(cleaned.toLowerCase())) return cleaned.toLowerCase();
  if (/^[A-Za-z0-9_-]+$/u.test(cleaned)) return cleaned;
  return `'${escapeCssSingleQuoted(cleaned)}'`;
}

export function normalizeFontFamilyListValue(
  rawValue: string,
  entries: readonly BundledFontManifestEntry[] = BUNDLED_FONT_MANIFEST,
): string {
  const lookup = buildLookupMap(entries);
  const tokens = splitCssFontList(rawValue);
  if (tokens.length === 0) return rawValue;
  const output: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const cleaned = unquoteFontToken(token);
    if (cleaned.length === 0) continue;
    const stripped = stripKnownPrefix(cleaned, lookup);
    const matched = lookup.get(normalizeLookupKey(stripped));
    if (matched) {
      const canonical = formatCssFontToken(matched.family);
      if (!seen.has(canonical.toLowerCase())) {
        seen.add(canonical.toLowerCase());
        output.push(canonical);
      }
      // Retain original stripped alias as a secondary fallback if different from canonical.
      if (normalizeLookupKey(stripped) !== normalizeLookupKey(matched.family)) {
        const aliasToken = formatCssFontToken(stripped);
        if (!seen.has(aliasToken.toLowerCase())) {
          seen.add(aliasToken.toLowerCase());
          output.push(aliasToken);
        }
      }
    } else {
      const formatted = formatCssFontToken(cleaned);
      if (!seen.has(formatted.toLowerCase())) {
        seen.add(formatted.toLowerCase());
        output.push(formatted);
      }
    }
  }
  return output.length > 0 ? output.join(', ') : rawValue;
}

const CSS_FONT_FAMILY_DECL_RE = /(?<![A-Za-z0-9_-])(font-family\s*:\s*)((?:'[^']*'|"[^"]*"|[^;{}])+)/giu;

/** Normalizes legacy subset/prefixed `font-family` attributes and inline CSS declarations
 * in SVG markup so CoreText / `sharp` and browsers match bundled font families reliably. */
export function normalizeSvgFontFamilies(
  svg: string,
  entries: readonly BundledFontManifestEntry[] = BUNDLED_FONT_MANIFEST,
): string {
  // 1. Normalize `font-family="..."` or `font-family='...'` XML attributes (skip `data-font-family=`).
  let result = svg.replace(
    /(?<![A-Za-z0-9_-])(font-family\s*=\s*)(?:"([^"]*)"|'([^']*)')/gu,
    (_full, prefix: string, doubleVal: string | undefined, singleVal: string | undefined) => {
      const quote = doubleVal !== undefined ? '"' : "'";
      const value = decodeXmlEntities(doubleVal ?? singleVal ?? '');
      const normalized = normalizeFontFamilyListValue(value, entries);
      const safe = quote === '"' ? normalized.replace(/"/gu, "'") : normalized.replace(/'/gu, '"');
      return `${prefix}${quote}${safe}${quote}`;
    },
  );
  // 2. Normalize CSS `font-family:...` inside `style="..."` or `style='...'` attributes.
  result = result.replace(
    /(?<![A-Za-z0-9_-])(style\s*=\s*)(?:"([^"]*)"|'([^']*)')/gu,
    (_full, prefix: string, doubleVal: string | undefined, singleVal: string | undefined) => {
      const quote = doubleVal !== undefined ? '"' : "'";
      const body = decodeXmlEntities(doubleVal ?? singleVal ?? '');
      const updated = body.replace(
        CSS_FONT_FAMILY_DECL_RE,
        (_m, declPrefix: string, val: string) => {
          const normalized = normalizeFontFamilyListValue(val, entries);
          const safe = quote === '"' ? normalized.replace(/"/gu, "'") : normalized.replace(/'/gu, '"');
          return `${declPrefix}${safe}`;
        },
      );
      const safeAttr = quote === '"' ? updated.replace(/"/gu, '&quot;') : updated.replace(/'/gu, '&#39;');
      return `${prefix}${quote}${safeAttr}${quote}`;
    },
  );
  // 3. Normalize CSS `font-family:...` inside `<style>...</style>` blocks.
  result = result.replace(
    /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/giu,
    (_full, open: string, cssBody: string, close: string) => {
      const updated = decodeXmlEntities(cssBody).replace(
        CSS_FONT_FAMILY_DECL_RE,
        (_m, declPrefix: string, val: string) => `${declPrefix}${normalizeFontFamilyListValue(val, entries)}`,
      );
      return `${open}${updated}${close}`;
    },
  );
  return result;
}

export function extractSvgReferencedFontFamilies(
  svg: string,
  entries: readonly BundledFontManifestEntry[] = BUNDLED_FONT_MANIFEST,
): {
  readonly matched: readonly BundledFontManifestEntry[];
  readonly unresolved: readonly string[];
} {
  const lookup = buildLookupMap(entries);
  const rawNames: string[] = [];
  for (const match of svg.matchAll(/(?<![A-Za-z0-9_-])font-family\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) {
    const val = match[1] ?? match[2];
    if (val !== undefined) rawNames.push(...splitCssFontList(decodeXmlEntities(val)));
  }
  for (const match of svg.matchAll(/(?<![A-Za-z0-9_-])style\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) {
    const styleBody = decodeXmlEntities(match[1] ?? match[2] ?? '');
    for (const decl of styleBody.matchAll(CSS_FONT_FAMILY_DECL_RE)) {
      if (decl[2] !== undefined) rawNames.push(...splitCssFontList(decl[2]));
    }
  }
  for (const match of svg.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/giu)) {
    const cssBody = decodeXmlEntities(match[1] ?? '');
    for (const decl of cssBody.matchAll(CSS_FONT_FAMILY_DECL_RE)) {
      if (decl[2] !== undefined) rawNames.push(...splitCssFontList(decl[2]));
    }
  }

  const matched: BundledFontManifestEntry[] = [];
  const matchedFamilies = new Set<string>();
  const unresolved: string[] = [];
  const unresolvedKeys = new Set<string>();

  for (const token of rawNames) {
    const cleaned = unquoteFontToken(token);
    if (cleaned.length === 0 || GENERIC_CSS_FAMILIES.has(cleaned.toLowerCase())) continue;
    const stripped = stripKnownPrefix(cleaned, lookup);
    const entry = lookup.get(normalizeLookupKey(stripped));
    if (entry) {
      if (!matchedFamilies.has(entry.family)) {
        matchedFamilies.add(entry.family);
        matched.push(entry);
      }
    } else {
      const key = normalizeLookupKey(cleaned);
      if (!unresolvedKeys.has(key)) {
        unresolvedKeys.add(key);
        unresolved.push(cleaned);
      }
    }
  }
  return {matched, unresolved};
}

export function selectFacesForSvg(entry: BundledFontManifestEntry, svg: string): readonly FontFaceAsset[] {
  if (entry.faces.length <= 1) return entry.faces;
  const usesBold = /\bfont-weight\s*(?:=|:)\s*["']?\s*(?:bold|bolder|[6-9]00)\b/iu.test(svg) || /<(?:b|strong)\b/iu.test(svg);
  const usesItalic = /\bfont-style\s*(?:=|:)\s*["']?\s*(?:italic|oblique)\b/iu.test(svg) || /<(?:i|em)\b/iu.test(svg);

  const selected: FontFaceAsset[] = [];
  const pushFace = (face: FontFaceAsset | undefined): void => {
    if (face !== undefined && !selected.some(item => item.file === face.file)) {
      selected.push(face);
    }
  };
  // Always keep Regular (normal 400 or lowest weight normal) so text has a base face.
  const regular = entry.faces.find(f => f.style === 'normal' && f.weight === 400)
    ?? entry.faces.find(f => f.style === 'normal')
    ?? entry.faces[0];
  pushFace(regular);
  if (usesBold) {
    pushFace(entry.faces.find(f => f.style === 'normal' && f.weight >= 600));
  }
  if (usesItalic) {
    pushFace(entry.faces.find(f => f.style === 'italic' && f.weight === 400) ?? entry.faces.find(f => f.style === 'italic'));
  }
  if (usesBold && usesItalic) {
    pushFace(entry.faces.find(f => f.style === 'italic' && f.weight >= 600));
  }
  return selected;
}

export function formatFontFaceRule(familyName: string, face: FontFaceAsset, srcUrl: string): string {
  const safeFamily = escapeCssSingleQuoted(familyName);
  return [
    '@font-face {',
    `  font-family: '${safeFamily}';`,
    `  src: url('${srcUrl}') format('${face.format}');`,
    `  font-weight: ${face.weight};`,
    `  font-style: ${face.style};`,
    '  font-display: swap;',
    '}',
  ].join('\n');
}

export function injectSvgFontFaces(svg: string, css: string): string {
  if (css.trim().length === 0) return svg;
  // Strip any previously injected Core font defs block to keep embedding idempotent.
  const stripped = svg.replace(/<defs\s+data-ra-embedded-fonts=["']true["'][^>]*>[\s\S]*?<\/defs>\s*/gu, '');
  const match = /<svg\b[^>]*>/u.exec(stripped);
  if (!match) return stripped;
  const insertAt = match.index + match[0].length;
  const block = `\n<defs data-ra-embedded-fonts="true"><style type="text/css"><![CDATA[\n${css}\n]]></style></defs>`;
  return `${stripped.slice(0, insertAt)}${block}${stripped.slice(insertAt)}`;
}

export function containsCjkCharacters(text: string): boolean {
  return /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/u.test(text);
}
