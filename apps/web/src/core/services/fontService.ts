import {isAppPreview} from "../runtime/appRuntime";
import {hasElectronBridge, invoke} from "../runtime/platformCore";

export type FontCategory = "sans" | "serif" | "mono" | "math" | "cjk" | "system";
export type FontSource = "bundled" | "system";
export type FontFaceStyle = "normal" | "italic";
export type FontFaceFormat = "truetype" | "opentype" | "woff" | "woff2";
export type FontFaceCssMode = "url" | "data-uri";

export interface FontFaceAsset {
  readonly file: string;
  readonly weight: number;
  readonly style: FontFaceStyle;
  readonly format: FontFaceFormat;
  readonly assetPath: string;
}

export interface FontFamilyEntry {
  readonly family: string;
  readonly displayName: string;
  readonly category: FontCategory;
  readonly source: FontSource;
  readonly cssStack: string;
  readonly aliases: readonly string[];
  readonly faces?: readonly FontFaceAsset[];
}

export interface ListFontsOptions {
  readonly includeSystem?: boolean;
  readonly refresh?: boolean;
}

export interface FontFaceCssOptions {
  readonly families?: readonly string[];
  readonly mode?: FontFaceCssMode;
}

export interface EmbedSvgFontsResult {
  readonly svg: string;
  readonly embeddedFamilies: readonly string[];
  readonly skippedFamilies: readonly string[];
}

interface ManifestFamily extends FontFamilyEntry {
  readonly embeddableInSvg: boolean;
  readonly faces: readonly FontFaceAsset[];
}

const CJK_FALLBACK_STACK = "'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Source Han Sans SC', sans-serif";

const GENERIC_CSS_FAMILIES = new Set([
  "sans-serif",
  "serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
  "ui-rounded",
  "math",
  "emoji",
  "fangsong",
  "inherit",
  "initial",
  "unset",
]);

const BASELINE_MANIFEST: readonly ManifestFamily[] = [
  {
    family: "Carlito",
    displayName: "Carlito",
    category: "sans",
    source: "bundled",
    cssStack: "'Carlito', 'Calibri', 'Arimo', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'ResearchAssistantSans', sans-serif",
    aliases: ["Calibri"],
    embeddableInSvg: true,
    faces: [
      {file: "Carlito-Regular.ttf", weight: 400, style: "normal", format: "truetype", assetPath: "/resources/fonts/Carlito-Regular.ttf"},
      {file: "Carlito-Bold.ttf", weight: 700, style: "normal", format: "truetype", assetPath: "/resources/fonts/Carlito-Bold.ttf"},
      {file: "Carlito-Italic.ttf", weight: 400, style: "italic", format: "truetype", assetPath: "/resources/fonts/Carlito-Italic.ttf"},
      {file: "Carlito-BoldItalic.ttf", weight: 700, style: "italic", format: "truetype", assetPath: "/resources/fonts/Carlito-BoldItalic.ttf"},
    ],
  },
  {
    family: "Arimo",
    displayName: "Arimo",
    category: "sans",
    source: "bundled",
    cssStack: "'Arimo', 'Arial', 'Liberation Sans', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'ResearchAssistantSans', sans-serif",
    aliases: ["Arial", "Liberation Sans"],
    embeddableInSvg: true,
    faces: [
      {file: "Arimo-Regular.ttf", weight: 400, style: "normal", format: "truetype", assetPath: "/resources/fonts/Arimo-Regular.ttf"},
      {file: "Arimo-Bold.ttf", weight: 700, style: "normal", format: "truetype", assetPath: "/resources/fonts/Arimo-Bold.ttf"},
      {file: "Arimo-Italic.ttf", weight: 400, style: "italic", format: "truetype", assetPath: "/resources/fonts/Arimo-Italic.ttf"},
      {file: "Arimo-BoldItalic.ttf", weight: 700, style: "italic", format: "truetype", assetPath: "/resources/fonts/Arimo-BoldItalic.ttf"},
    ],
  },
  {
    family: "Inter",
    displayName: "Inter",
    category: "sans",
    source: "bundled",
    cssStack: "'Inter', 'Inter UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'ResearchAssistantSans', sans-serif",
    aliases: ["Inter UI"],
    embeddableInSvg: true,
    faces: [
      {file: "Inter-Regular.otf", weight: 400, style: "normal", format: "opentype", assetPath: "/resources/fonts/Inter-Regular.otf"},
      {file: "Inter-Bold.otf", weight: 700, style: "normal", format: "opentype", assetPath: "/resources/fonts/Inter-Bold.otf"},
      {file: "Inter-Italic.otf", weight: 400, style: "italic", format: "opentype", assetPath: "/resources/fonts/Inter-Italic.otf"},
      {file: "Inter-BoldItalic.otf", weight: 700, style: "italic", format: "opentype", assetPath: "/resources/fonts/Inter-BoldItalic.otf"},
    ],
  },
  {
    family: "Roboto",
    displayName: "Roboto",
    category: "sans",
    source: "bundled",
    cssStack: "'Roboto', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'ResearchAssistantSans', sans-serif",
    aliases: [],
    embeddableInSvg: true,
    faces: [
      {file: "Roboto-Regular.otf", weight: 400, style: "normal", format: "opentype", assetPath: "/resources/fonts/Roboto-Regular.otf"},
      {file: "Roboto-Bold.otf", weight: 700, style: "normal", format: "opentype", assetPath: "/resources/fonts/Roboto-Bold.otf"},
      {file: "Roboto-Italic.otf", weight: 400, style: "italic", format: "opentype", assetPath: "/resources/fonts/Roboto-Italic.otf"},
      {file: "Roboto-BoldItalic.otf", weight: 700, style: "italic", format: "opentype", assetPath: "/resources/fonts/Roboto-BoldItalic.otf"},
    ],
  },
  {
    family: "Source Sans Pro",
    displayName: "Source Sans Pro",
    category: "sans",
    source: "bundled",
    cssStack: "'Source Sans Pro', 'Source Sans', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'ResearchAssistantSans', sans-serif",
    aliases: ["Source Sans", "SourceSansPro"],
    embeddableInSvg: true,
    faces: [
      {file: "SourceSansPro-Regular.otf", weight: 400, style: "normal", format: "opentype", assetPath: "/resources/fonts/SourceSansPro-Regular.otf"},
      {file: "SourceSansPro-Bold.otf", weight: 700, style: "normal", format: "opentype", assetPath: "/resources/fonts/SourceSansPro-Bold.otf"},
      {file: "SourceSansPro-BoldIt.otf", weight: 700, style: "italic", format: "opentype", assetPath: "/resources/fonts/SourceSansPro-BoldIt.otf"},
    ],
  },
  {
    family: "DejaVu Sans",
    displayName: "DejaVu Sans",
    category: "sans",
    source: "bundled",
    cssStack: "'DejaVu Sans', 'Verdana', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'ResearchAssistantSans', sans-serif",
    aliases: ["DejaVuSans", "Verdana"],
    embeddableInSvg: true,
    faces: [
      {file: "DejaVuSans.ttf", weight: 400, style: "normal", format: "truetype", assetPath: "/resources/fonts/DejaVuSans.ttf"},
      {file: "DejaVuSans-Bold.ttf", weight: 700, style: "normal", format: "truetype", assetPath: "/resources/fonts/DejaVuSans-Bold.ttf"},
      {file: "DejaVuSans-Oblique.ttf", weight: 400, style: "italic", format: "truetype", assetPath: "/resources/fonts/DejaVuSans-Oblique.ttf"},
    ],
  },
  {
    family: "TeX Gyre Heros",
    displayName: "TeX Gyre Heros",
    category: "sans",
    source: "bundled",
    cssStack: "'TeX Gyre Heros', 'Helvetica', 'Helvetica Neue', 'Nimbus Sans', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'ResearchAssistantSans', sans-serif",
    aliases: ["TeXGyreHeros", "Helvetica", "Helvetica Neue", "Nimbus Sans"],
    embeddableInSvg: true,
    faces: [
      {file: "texgyreheros-regular.otf", weight: 400, style: "normal", format: "opentype", assetPath: "/resources/fonts/texgyreheros-regular.otf"},
      {file: "texgyreheros-bold.otf", weight: 700, style: "normal", format: "opentype", assetPath: "/resources/fonts/texgyreheros-bold.otf"},
      {file: "texgyreheros-italic.otf", weight: 400, style: "italic", format: "opentype", assetPath: "/resources/fonts/texgyreheros-italic.otf"},
      {file: "texgyreheros-bolditalic.otf", weight: 700, style: "italic", format: "opentype", assetPath: "/resources/fonts/texgyreheros-bolditalic.otf"},
    ],
  },
  {
    family: "Latin Modern Sans",
    displayName: "Latin Modern Sans",
    category: "sans",
    source: "bundled",
    cssStack: "'Latin Modern Sans', 'LM Sans 10', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'ResearchAssistantSans', sans-serif",
    aliases: ["LM Sans 10", "lmsans10", "cmss10"],
    embeddableInSvg: true,
    faces: [
      {file: "lmsans10-regular.otf", weight: 400, style: "normal", format: "opentype", assetPath: "/resources/fonts/lmsans10-regular.otf"},
      {file: "lmsans10-bold.otf", weight: 700, style: "normal", format: "opentype", assetPath: "/resources/fonts/lmsans10-bold.otf"},
      {file: "lmsans10-oblique.otf", weight: 400, style: "italic", format: "opentype", assetPath: "/resources/fonts/lmsans10-oblique.otf"},
      {file: "lmsans10-boldoblique.otf", weight: 700, style: "italic", format: "opentype", assetPath: "/resources/fonts/lmsans10-boldoblique.otf"},
    ],
  },
  {
    family: "Tinos",
    displayName: "Tinos",
    category: "serif",
    source: "bundled",
    cssStack: "'Tinos', 'Times New Roman', 'Liberation Serif', 'Songti SC', 'SimSun', 'Noto Serif CJK SC', 'ResearchAssistantSans', serif",
    aliases: ["Times New Roman", "Liberation Serif"],
    embeddableInSvg: true,
    faces: [
      {file: "Tinos-Regular.ttf", weight: 400, style: "normal", format: "truetype", assetPath: "/resources/fonts/Tinos-Regular.ttf"},
      {file: "Tinos-Bold.ttf", weight: 700, style: "normal", format: "truetype", assetPath: "/resources/fonts/Tinos-Bold.ttf"},
      {file: "Tinos-Italic.ttf", weight: 400, style: "italic", format: "truetype", assetPath: "/resources/fonts/Tinos-Italic.ttf"},
      {file: "Tinos-BoldItalic.ttf", weight: 700, style: "italic", format: "truetype", assetPath: "/resources/fonts/Tinos-BoldItalic.ttf"},
    ],
  },
  {
    family: "TeX Gyre Termes",
    displayName: "TeX Gyre Termes",
    category: "serif",
    source: "bundled",
    cssStack: "'TeX Gyre Termes', 'Times', 'Nimbus Roman', 'Songti SC', 'SimSun', 'Noto Serif CJK SC', 'ResearchAssistantSans', serif",
    aliases: ["TeXGyreTermes", "Times", "Nimbus Roman"],
    embeddableInSvg: true,
    faces: [
      {file: "texgyretermes-regular.otf", weight: 400, style: "normal", format: "opentype", assetPath: "/resources/fonts/texgyretermes-regular.otf"},
      {file: "texgyretermes-bold.otf", weight: 700, style: "normal", format: "opentype", assetPath: "/resources/fonts/texgyretermes-bold.otf"},
      {file: "texgyretermes-italic.otf", weight: 400, style: "italic", format: "opentype", assetPath: "/resources/fonts/texgyretermes-italic.otf"},
      {file: "texgyretermes-bolditalic.otf", weight: 700, style: "italic", format: "opentype", assetPath: "/resources/fonts/texgyretermes-bolditalic.otf"},
    ],
  },
  {
    family: "Latin Modern Roman",
    displayName: "Latin Modern Roman",
    category: "serif",
    source: "bundled",
    cssStack: "'Latin Modern Roman', 'LM Roman 10', 'Computer Modern', 'CMU Serif', 'Songti SC', 'SimSun', 'Noto Serif CJK SC', 'ResearchAssistantSans', serif",
    aliases: ["LM Roman 10", "lmroman10", "Computer Modern", "CMU Serif", "cmr10"],
    embeddableInSvg: true,
    faces: [
      {file: "lmroman10-regular.otf", weight: 400, style: "normal", format: "opentype", assetPath: "/resources/fonts/lmroman10-regular.otf"},
      {file: "lmroman10-bold.otf", weight: 700, style: "normal", format: "opentype", assetPath: "/resources/fonts/lmroman10-bold.otf"},
      {file: "lmroman10-italic.otf", weight: 400, style: "italic", format: "opentype", assetPath: "/resources/fonts/lmroman10-italic.otf"},
      {file: "lmroman10-bolditalic.otf", weight: 700, style: "italic", format: "opentype", assetPath: "/resources/fonts/lmroman10-bolditalic.otf"},
    ],
  },
  {
    family: "Inconsolata",
    displayName: "Inconsolata",
    category: "mono",
    source: "bundled",
    cssStack: "'Inconsolata', 'Consolas', 'Courier New', 'Liberation Mono', 'PingFang SC', 'Microsoft YaHei', 'ResearchAssistantSans', monospace",
    aliases: ["Inconsolata Bold", "Consolas", "Courier New", "Liberation Mono"],
    embeddableInSvg: true,
    faces: [
      {file: "Inconsolata-Regular.ttf", weight: 400, style: "normal", format: "truetype", assetPath: "/resources/fonts/Inconsolata-Regular.ttf"},
      {file: "Inconsolata-Bold.ttf", weight: 700, style: "normal", format: "truetype", assetPath: "/resources/fonts/Inconsolata-Bold.ttf"},
    ],
  },
  {
    family: "STIX Two Math",
    displayName: "STIX Two Math",
    category: "math",
    source: "bundled",
    cssStack: "'STIX Two Math', 'STIX General', 'Cambria Math', 'Latin Modern Math', serif",
    aliases: ["STIXTwoMath", "STIX General", "Cambria Math", "Latin Modern Math"],
    embeddableInSvg: true,
    faces: [
      {file: "STIXTwoMath-Regular.ttf", weight: 400, style: "normal", format: "truetype", assetPath: "/resources/fonts/STIXTwoMath-Regular.ttf"},
    ],
  },
  {
    family: "ResearchAssistantSans",
    displayName: "ResearchAssistantSans (Noto Sans SC)",
    category: "cjk",
    source: "bundled",
    cssStack: "'ResearchAssistantSans', 'Noto Sans SC', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif",
    aliases: ["Noto Sans SC", "Noto Sans CJK SC", "Research Assistant Sans", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Source Han Sans SC", "WenQuanYi Micro Hei", "SimHei"],
    embeddableInSvg: false,
    faces: [
      {file: "ResearchAssistantSans-Regular.ttf", weight: 400, style: "normal", format: "truetype", assetPath: "/resources/note-pdf-fonts/ResearchAssistantSans-Regular.ttf"},
      {file: "ResearchAssistantSans-Bold.ttf", weight: 700, style: "normal", format: "truetype", assetPath: "/resources/note-pdf-fonts/ResearchAssistantSans-Bold.ttf"},
    ],
  },
];

let cachedPreviewManifest: readonly ManifestFamily[] | null = null;
const cachedAssetDataUri = new Map<string, string>();

function shouldUseCoreCommand(): boolean {
  return hasElectronBridge() && !isAppPreview();
}

const MAX_SVG_FONT_EMBED_BYTES = 16 * 1024 * 1024;
const FACE_STYLE_SUFFIX_RE = /[-_\s]+(?:regular|bolditalic|boldoblique|boldit|bold|italic|oblique|medium|semibold|light|thin|black|book|roman)$/iu;
const CSS_FONT_FAMILY_DECL_RE = /(?<![A-Za-z0-9_-])(font-family\s*:\s*)((?:'[^']*'|"[^"]*"|[^;{}])+)/giu;

function escapeCssSingleQuoted(value: string): string {
  return value.replace(/\\/gu, "\\\\").replace(/'/gu, "\\'");
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&quot;|&#34;|&#x22;/giu, '"')
    .replace(/&apos;|&#39;|&#x27;/giu, "'")
    .replace(/&amp;/giu, "&");
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function unquoteToken(token: string): string {
  const trimmed = token.trim();
  if (trimmed.length >= 2 && ((trimmed[0] === "'" && trimmed.at(-1) === "'") || (trimmed[0] === '"' && trimmed.at(-1) === '"'))) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function lookupKey(value: string): string {
  return value.trim().replace(/\s+/gu, " ").toLowerCase();
}

function splitFontList(rawValue: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < rawValue.length; i += 1) {
    const ch = rawValue[i]!;
    if (quote !== null) {
      current += ch;
      if (ch === quote && rawValue[i - 1] !== "\\") quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ",") {
      const trimmed = current.trim();
      if (trimmed.length > 0) tokens.push(trimmed);
      current = "";
      continue;
    }
    current += ch;
  }
  const tail = current.trim();
  if (tail.length > 0) tokens.push(tail);
  return tokens;
}

function stripKnownFontPrefix(cleaned: string, manifest: readonly ManifestFamily[]): string {
  if (!cleaned) return "";
  const directKey = lookupKey(cleaned);
  if (manifest.some(item => lookupKey(item.family) === directKey || item.aliases.some(alias => lookupKey(alias) === directKey))) {
    return cleaned;
  }
  const bases = [
    cleaned,
    cleaned.replace(/^[A-Z]{6}\+/u, ""),
    cleaned.replace(/^[A-Za-z][A-Za-z0-9]*Source[-_]/u, ""),
    cleaned.replace(/^[A-Z]{6}\+[A-Za-z][A-Za-z0-9]*Source[-_]/u, ""),
  ];
  for (const base of bases) {
    const baseKey = lookupKey(base);
    if (base !== cleaned && manifest.some(item => lookupKey(item.family) === baseKey || item.aliases.some(alias => lookupKey(alias) === baseKey))) {
      return base;
    }
    const withoutFace = base.replace(FACE_STYLE_SUFFIX_RE, "").trim();
    const faceKey = lookupKey(withoutFace);
    if (withoutFace.length > 0 && withoutFace !== base && manifest.some(item => lookupKey(item.family) === faceKey || item.aliases.some(alias => lookupKey(alias) === faceKey))) {
      return withoutFace;
    }
  }
  return cleaned;
}

function findManifestMatch(name: string, manifest: readonly ManifestFamily[]): ManifestFamily | undefined {
  const cleaned = unquoteToken(name);
  if (!cleaned) return undefined;
  const stripped = stripKnownFontPrefix(cleaned, manifest);
  const key = lookupKey(stripped);
  return manifest.find(item =>
    lookupKey(item.family) === key || item.aliases.some(alias => lookupKey(alias) === key));
}

function formatFontToken(name: string): string {
  const cleaned = unquoteToken(name);
  if (GENERIC_CSS_FAMILIES.has(cleaned.toLowerCase())) return cleaned.toLowerCase();
  if (/^[A-Za-z0-9_-]+$/u.test(cleaned)) return cleaned;
  return `'${escapeCssSingleQuoted(cleaned)}'`;
}

function normalizeSvgFamiliesBrowser(svg: string, manifest: readonly ManifestFamily[]): string {
  const normalizeList = (rawValue: string): string => {
    const tokens = splitFontList(rawValue);
    if (tokens.length === 0) return rawValue;
    const out: string[] = [];
    const seen = new Set<string>();
    for (const token of tokens) {
      const cleaned = unquoteToken(token);
      if (!cleaned) continue;
      const stripped = stripKnownFontPrefix(cleaned, manifest);
      const matched = findManifestMatch(cleaned, manifest);
      if (matched) {
        const canonical = formatFontToken(matched.family);
        if (!seen.has(canonical.toLowerCase())) {
          seen.add(canonical.toLowerCase());
          out.push(canonical);
        }
        if (lookupKey(stripped) !== lookupKey(matched.family)) {
          const aliasTok = formatFontToken(stripped);
          if (!seen.has(aliasTok.toLowerCase())) {
            seen.add(aliasTok.toLowerCase());
            out.push(aliasTok);
          }
        }
      } else {
        const formatted = formatFontToken(cleaned);
        if (!seen.has(formatted.toLowerCase())) {
          seen.add(formatted.toLowerCase());
          out.push(formatted);
        }
      }
    }
    return out.length > 0 ? out.join(", ") : rawValue;
  };

  let result = svg.replace(
    /(?<![A-Za-z0-9_-])(font-family\s*=\s*)(?:"([^"]*)"|'([^']*)')/gu,
    (_full, prefix: string, doubleVal: string | undefined, singleVal: string | undefined) => {
      const quote = doubleVal !== undefined ? '"' : "'";
      const value = decodeXmlEntities(doubleVal ?? singleVal ?? "");
      const normalized = normalizeList(value);
      const safe = quote === '"' ? normalized.replace(/"/gu, "'") : normalized.replace(/'/gu, '"');
      return `${prefix}${quote}${safe}${quote}`;
    },
  );
  result = result.replace(
    /(?<![A-Za-z0-9_-])(style\s*=\s*)(?:"([^"]*)"|'([^']*)')/gu,
    (_full, prefix: string, doubleVal: string | undefined, singleVal: string | undefined) => {
      const quote = doubleVal !== undefined ? '"' : "'";
      const body = decodeXmlEntities(doubleVal ?? singleVal ?? "");
      const updated = body.replace(
        CSS_FONT_FAMILY_DECL_RE,
        (_m, declPrefix: string, val: string) => {
          const normalized = normalizeList(val);
          const safe = quote === '"' ? normalized.replace(/"/gu, "'") : normalized.replace(/'/gu, '"');
          return `${declPrefix}${safe}`;
        },
      );
      const safeAttr = quote === '"' ? updated.replace(/"/gu, "&quot;") : updated.replace(/'/gu, "&#39;");
      return `${prefix}${quote}${safeAttr}${quote}`;
    },
  );
  result = result.replace(
    /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/giu,
    (_full, open: string, cssBody: string, close: string) => {
      const updated = decodeXmlEntities(cssBody).replace(
        CSS_FONT_FAMILY_DECL_RE,
        (_m, declPrefix: string, val: string) => `${declPrefix}${normalizeList(val)}`,
      );
      return `${open}${updated}${close}`;
    },
  );
  return result;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function fontMime(format: FontFaceFormat): string {
  switch (format) {
    case "opentype":
      return "font/otf";
    case "woff":
      return "font/woff";
    case "woff2":
      return "font/woff2";
    default:
      return "font/ttf";
  }
}

async function fetchManifestBrowser(): Promise<readonly ManifestFamily[]> {
  if (cachedPreviewManifest !== null) return cachedPreviewManifest;
  if (typeof fetch !== "function") {
    cachedPreviewManifest = BASELINE_MANIFEST;
    return cachedPreviewManifest;
  }
  try {
    const response = await fetch("/resources/fonts/manifest.json");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const parsed = (await response.json()) as {readonly schemaVersion?: unknown; readonly families?: unknown};
    if (parsed.schemaVersion === 1 && Array.isArray(parsed.families) && parsed.families.length > 0) {
      cachedPreviewManifest = parsed.families.map((item): ManifestFamily => {
        const record = item as Record<string, unknown>;
        return {
          family: String(record.family),
          displayName: String(record.displayName ?? record.family),
          category: record.category as FontCategory,
          source: "bundled",
          cssStack: String(record.cssStack ?? `'${String(record.family)}', sans-serif`),
          aliases: Array.isArray(record.aliases) ? record.aliases.map(String) : [],
          embeddableInSvg: record.embeddableInSvg !== false,
          faces: Array.isArray(record.faces) ? (record.faces as FontFaceAsset[]) : [],
        };
      });
      return cachedPreviewManifest;
    }
  } catch {
    // Fall back to static baseline manifest in isolated test / preview hosts.
  }
  cachedPreviewManifest = BASELINE_MANIFEST;
  return cachedPreviewManifest;
}

async function fetchFontFaceDataUri(face: FontFaceAsset): Promise<string | null> {
  const existing = cachedAssetDataUri.get(face.assetPath);
  if (existing !== undefined) return existing;
  if (typeof fetch !== "function") return null;
  try {
    const response = await fetch(face.assetPath);
    if (!response.ok) return null;
    const buffer = await response.arrayBuffer();
    const dataUri = `data:${fontMime(face.format)};base64,${bytesToBase64(new Uint8Array(buffer))}`;
    cachedAssetDataUri.set(face.assetPath, dataUri);
    return dataUri;
  } catch {
    return null;
  }
}

function formatRule(family: string, face: FontFaceAsset, src: string): string {
  const escaped = escapeCssSingleQuoted(family);
  return `@font-face {\n  font-family: '${escaped}';\n  src: url('${src}') format('${face.format}');\n  font-weight: ${face.weight};\n  font-style: ${face.style};\n  font-display: swap;\n}`;
}

function appendCjkFallbackBrowser(value: string, includeLatinElements: boolean): string {
  const hasCjkToken = /ResearchAssistantSans|Noto Sans SC/iu.test(value);
  if (!includeLatinElements && !hasCjkToken) return value;
  const tokens = splitFontList(value);
  if (tokens.length === 0) return value;

  const existingKeys = new Set(
    tokens.map(token => token.trim().replace(/^['"]|['"]$/gu, "").toLowerCase()),
  );
  const trailingGenerics: string[] = [];
  const headTokens: string[] = [...tokens];
  while (headTokens.length > 0) {
    const last = headTokens[headTokens.length - 1]!.trim().replace(/^['"]|['"]$/gu, "").toLowerCase();
    if (GENERIC_CSS_FAMILIES.has(last)) {
      trailingGenerics.unshift(headTokens.pop()!.trim());
    } else {
      break;
    }
  }

  const fallbackTokens = includeLatinElements
    ? ["ResearchAssistantSans", ...splitFontList(CJK_FALLBACK_STACK)]
    : splitFontList(CJK_FALLBACK_STACK);
  let changed = false;
  for (const fallback of fallbackTokens) {
    const key = fallback.trim().replace(/^['"]|['"]$/gu, "").toLowerCase();
    if (!existingKeys.has(key)) {
      existingKeys.add(key);
      if (GENERIC_CSS_FAMILIES.has(key)) {
        if (trailingGenerics.length === 0) trailingGenerics.push(fallback);
      } else {
        headTokens.push(fallback);
      }
      changed = true;
    }
  }
  if (!changed) return value;
  return [...headTokens, ...trailingGenerics].join(", ");
}

function ensureCjkFallbackInSvgBrowser(svg: string, includeLatinElements: boolean): string {
  let result = svg.replace(
    /(?<![A-Za-z0-9_-])(font-family\s*=\s*)(?:"([^"]*)"|'([^']*)')/gu,
    (_full, prefix: string, doubleVal: string | undefined, singleVal: string | undefined) => {
      const quote = doubleVal !== undefined ? '"' : "'";
      const val = decodeXmlEntities(doubleVal ?? singleVal ?? "");
      const updated = appendCjkFallbackBrowser(val, includeLatinElements);
      const safe = quote === '"' ? updated.replace(/"/gu, "'") : updated.replace(/'/gu, '"');
      return `${prefix}${quote}${safe}${quote}`;
    },
  );
  result = result.replace(
    /(?<![A-Za-z0-9_-])(style\s*=\s*)(?:"([^"]*)"|'([^']*)')/gu,
    (_full, prefix: string, doubleVal: string | undefined, singleVal: string | undefined) => {
      const quote = doubleVal !== undefined ? '"' : "'";
      const body = decodeXmlEntities(doubleVal ?? singleVal ?? "");
      const updated = body.replace(
        CSS_FONT_FAMILY_DECL_RE,
        (_m, declPrefix: string, val: string) => {
          const next = appendCjkFallbackBrowser(val, includeLatinElements);
          const safe = quote === '"' ? next.replace(/"/gu, "'") : next.replace(/'/gu, '"');
          return `${declPrefix}${safe}`;
        },
      );
      const safeAttr = quote === '"' ? updated.replace(/"/gu, "&quot;") : updated.replace(/'/gu, "&#39;");
      return `${prefix}${quote}${safeAttr}${quote}`;
    },
  );
  result = result.replace(
    /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/giu,
    (_full, open: string, cssBody: string, close: string) => {
      const updated = decodeXmlEntities(cssBody).replace(
        CSS_FONT_FAMILY_DECL_RE,
        (_m, declPrefix: string, val: string) => `${declPrefix}${appendCjkFallbackBrowser(val, includeLatinElements)}`,
      );
      return `${open}${updated}${close}`;
    },
  );
  return result;
}

export async function listFonts(options?: ListFontsOptions): Promise<readonly FontFamilyEntry[]> {
  if (shouldUseCoreCommand()) {
    const result = await invoke<{readonly fonts: readonly FontFamilyEntry[]}>("core_list_fonts", {
      includeSystem: options?.includeSystem ?? true,
      refresh: options?.refresh ?? false,
    });
    return result.fonts;
  }
  return fetchManifestBrowser();
}

export async function getFontFaceCss(options?: FontFaceCssOptions): Promise<string> {
  if (shouldUseCoreCommand()) {
    const result = await invoke<{readonly css: string}>("core_font_face_css", {
      families: options?.families ? [...options.families] : null,
      mode: options?.mode ?? "url",
    });
    return result.css;
  }
  const manifest = await fetchManifestBrowser();
  const mode: FontFaceCssMode = options?.mode ?? "url";
  const targets = options?.families && options.families.length > 0
    ? options.families
      .map(name => findManifestMatch(name, manifest))
      .filter((entry, idx, arr): entry is ManifestFamily => entry !== undefined && arr.findIndex(x => x?.family === entry.family) === idx)
    : (mode === "data-uri" ? manifest.filter(entry => entry.embeddableInSvg) : [...manifest]);

  const rules: string[] = [];
  for (const entry of targets) {
    for (const face of entry.faces) {
      if (mode === "url") {
        rules.push(formatRule(entry.family, face, face.assetPath));
      } else {
        const dataUri = await fetchFontFaceDataUri(face);
        if (dataUri) rules.push(formatRule(entry.family, face, dataUri));
      }
    }
  }
  return rules.join("\n");
}

export async function embedSvgFonts(svg: string, families?: readonly string[]): Promise<EmbedSvgFontsResult> {
  if (typeof svg !== "string" || svg.trim().length === 0) {
    throw Object.assign(new Error("SVG 输入不能为空"), {code: "FONT_EMBED_INPUT_INVALID"});
  }
  if (utf8ByteLength(svg) > MAX_SVG_FONT_EMBED_BYTES) {
    throw Object.assign(new Error("输入 SVG 大小超过 16 MiB 上限"), {code: "FONT_EMBED_INPUT_TOO_LARGE"});
  }
  if (shouldUseCoreCommand()) {
    return invoke<EmbedSvgFontsResult>("core_embed_svg_fonts", {
      svg,
      families: families ? [...families] : null,
    });
  }
  const manifest = await fetchManifestBrowser();
  let normalizedSvg = normalizeSvgFamiliesBrowser(svg, manifest);
  const referenced: ManifestFamily[] = [];
  const seen = new Set<string>();
  const addMatch = (rawName: string): void => {
    const entry = findManifestMatch(rawName, manifest);
    if (entry && !seen.has(entry.family)) {
      seen.add(entry.family);
      referenced.push(entry);
    }
  };
  for (const match of normalizedSvg.matchAll(/(?<![A-Za-z0-9_-])font-family\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) {
    const val = match[1] ?? match[2];
    if (val) splitFontList(decodeXmlEntities(val)).forEach(addMatch);
  }
  for (const match of normalizedSvg.matchAll(/(?<![A-Za-z0-9_-])style\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) {
    const styleBody = decodeXmlEntities(match[1] ?? match[2] ?? "");
    for (const decl of styleBody.matchAll(CSS_FONT_FAMILY_DECL_RE)) {
      if (decl[2]) splitFontList(decl[2]).forEach(addMatch);
    }
  }
  for (const match of normalizedSvg.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/giu)) {
    const cssBody = decodeXmlEntities(match[1] ?? "");
    for (const decl of cssBody.matchAll(CSS_FONT_FAMILY_DECL_RE)) {
      if (decl[2]) splitFontList(decl[2]).forEach(addMatch);
    }
  }
  if (families) families.forEach(addMatch);

  const usesBold = /\bfont-weight\s*(?:=|:)\s*["']?\s*(?:bold|bolder|[6-9]00)\b/iu.test(normalizedSvg) || /<(?:b|strong)\b/iu.test(normalizedSvg);
  const usesItalic = /\bfont-style\s*(?:=|:)\s*["']?\s*(?:italic|oblique)\b/iu.test(normalizedSvg) || /<(?:i|em)\b/iu.test(normalizedSvg);
  const rules: string[] = [];
  const embeddedFamilies: string[] = [];
  const skippedFamilies: string[] = [];

  for (const entry of referenced) {
    if (!entry.embeddableInSvg) {
      skippedFamilies.push(entry.family);
      continue;
    }
    const chosen: FontFaceAsset[] = [];
    const pushFace = (face: FontFaceAsset | undefined): void => {
      if (face && !chosen.some(item => item.file === face.file)) chosen.push(face);
    };
    pushFace(entry.faces.find(f => f.style === "normal" && f.weight === 400) ?? entry.faces.find(f => f.style === "normal") ?? entry.faces[0]);
    if (usesBold) pushFace(entry.faces.find(f => f.style === "normal" && f.weight >= 600));
    if (usesItalic) pushFace(entry.faces.find(f => f.style === "italic" && f.weight === 400) ?? entry.faces.find(f => f.style === "italic"));
    if (usesBold && usesItalic) pushFace(entry.faces.find(f => f.style === "italic" && f.weight >= 600));

    const familyRules: string[] = [];
    for (const face of chosen) {
      const dataUri = await fetchFontFaceDataUri(face);
      if (dataUri) familyRules.push(formatRule(entry.family, face, dataUri));
    }
    if (familyRules.length > 0) {
      embeddedFamilies.push(entry.family);
      rules.push(...familyRules);
    } else {
      skippedFamilies.push(entry.family);
    }
  }

  const hasCjk = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/u.test(normalizedSvg);
  if (skippedFamilies.length > 0 || hasCjk) {
    normalizedSvg = ensureCjkFallbackInSvgBrowser(normalizedSvg, hasCjk);
  }

  if (rules.length === 0) {
    return {svg: normalizedSvg, embeddedFamilies, skippedFamilies};
  }
  const stripped = normalizedSvg.replace(/<defs\s+data-ra-embedded-fonts=["']true["'][^>]*>[\s\S]*?<\/defs>\s*/gu, "");
  const openMatch = /<svg\b[^>]*>/u.exec(stripped);
  const finalSvg = openMatch
    ? `${stripped.slice(0, openMatch.index + openMatch[0].length)}\n<defs data-ra-embedded-fonts="true"><style type="text/css"><![CDATA[\n${rules.join("\n")}\n]]></style></defs>${stripped.slice(openMatch.index + openMatch[0].length)}`
    : stripped;
  if (utf8ByteLength(finalSvg) > MAX_SVG_FONT_EMBED_BYTES) {
    throw Object.assign(new Error("嵌入字体后的 SVG 大小超过 16 MiB 上限"), {code: "FONT_EMBED_OUTPUT_TOO_LARGE"});
  }
  return {svg: finalSvg, embeddedFamilies, skippedFamilies};
}

export function resolveFontStack(family: string, fonts?: readonly FontFamilyEntry[]): string {
  const cleaned = unquoteToken(family);
  if (!cleaned) return BASELINE_MANIFEST[0]!.cssStack;
  const key = lookupKey(cleaned);
  if (fonts && fonts.length > 0) {
    const found = fonts.find(entry =>
      lookupKey(entry.family) === key || entry.aliases.some(alias => lookupKey(alias) === key));
    if (found) return found.cssStack;
  }
  const baseline = findManifestMatch(cleaned, BASELINE_MANIFEST);
  if (baseline) return baseline.cssStack;
  const escaped = escapeCssSingleQuoted(cleaned);
  return `'${escaped}', ${CJK_FALLBACK_STACK}`;
}

export function clearFontServiceCache(): void {
  cachedPreviewManifest = null;
  cachedAssetDataUri.clear();
}
