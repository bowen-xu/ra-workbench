import type {AppHandle} from '../runtime/app-handle.mts';
import {
  loadBundledFontManifest,
  readFontFaceBytes,
  type FontAssetOptions,
} from './assets.mts';
import {
  CJK_FALLBACK_STACK,
  containsCjkCharacters,
  decodeXmlEntities,
  extractSvgReferencedFontFamilies,
  formatFontFaceRule,
  injectSvgFontFaces,
  normalizeSvgFontFamilies,
  resolveBundledFont,
  selectFacesForSvg,
  splitCssFontList,
} from './catalog.mts';

export const MAX_SVG_FONT_EMBED_BYTES = 16 * 1024 * 1024;
const CSS_FONT_FAMILY_DECL_RE = /(?<![A-Za-z0-9_-])(font-family\s*:\s*)((?:'[^']*'|"[^"]*"|[^;{}])+)/giu;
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
]);
import {listSystemFontFamilies} from './system-fonts.mts';
import {
  FontCommandError,
  type BundledFontManifestEntry,
  type EmbedSvgFontsResult,
  type FontAssetResolver,
  type FontFaceAsset,
  type FontFaceCssMode,
  type FontFaceCssResult,
  type FontFamilyEntry,
  type ListFontsResult,
} from './types.mts';

export interface FontCommandContext {
  readonly application?: Pick<AppHandle, 'appDataDirectory' | 'resolveResource'> | null;
  readonly fontAssets?: FontAssetResolver | null;
}

function fontMimeType(format: FontFaceAsset['format']): string {
  switch (format) {
    case 'opentype':
      return 'font/otf';
    case 'woff':
      return 'font/woff';
    case 'woff2':
      return 'font/woff2';
    default:
      return 'font/ttf';
  }
}

function toPublicEntry(entry: BundledFontManifestEntry): FontFamilyEntry {
  return {
    family: entry.family,
    displayName: entry.displayName,
    category: entry.category,
    source: 'bundled',
    cssStack: entry.cssStack,
    aliases: entry.aliases,
    faces: entry.faces,
  };
}

function appendCjkFallbackTokens(value: string, includeLatinElements: boolean): string {
  const hasCjkToken = /ResearchAssistantSans|Noto Sans SC/iu.test(value);
  if (!includeLatinElements && !hasCjkToken) return value;
  const tokens = splitCssFontList(value);
  if (tokens.length === 0) return value;

  const existingKeys = new Set(
    tokens.map(token => token.trim().replace(/^['"]|['"]$/gu, '').toLowerCase()),
  );
  const trailingGenerics: string[] = [];
  const headTokens: string[] = [...tokens];
  while (headTokens.length > 0) {
    const last = headTokens[headTokens.length - 1]!.trim().replace(/^['"]|['"]$/gu, '').toLowerCase();
    if (GENERIC_CSS_FAMILIES.has(last)) {
      trailingGenerics.unshift(headTokens.pop()!.trim());
    } else {
      break;
    }
  }

  const cjkFallbackTokens = includeLatinElements
    ? ['ResearchAssistantSans', ...splitCssFontList(CJK_FALLBACK_STACK)]
    : splitCssFontList(CJK_FALLBACK_STACK);
  let changed = false;
  for (const fallback of cjkFallbackTokens) {
    const key = fallback.trim().replace(/^['"]|['"]$/gu, '').toLowerCase();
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
  return [...headTokens, ...trailingGenerics].join(', ');
}

function ensureCjkFallbackInSvg(svg: string, includeLatinElements: boolean): string {
  let result = svg.replace(
    /(?<![A-Za-z0-9_-])(font-family\s*=\s*)(?:"([^"]*)"|'([^']*)')/gu,
    (_full, prefix: string, doubleVal: string | undefined, singleVal: string | undefined) => {
      const quote = doubleVal !== undefined ? '"' : "'";
      const val = decodeXmlEntities(doubleVal ?? singleVal ?? '');
      const updated = appendCjkFallbackTokens(val, includeLatinElements);
      const safe = quote === '"' ? updated.replace(/"/gu, "'") : updated.replace(/'/gu, '"');
      return `${prefix}${quote}${safe}${quote}`;
    },
  );
  result = result.replace(
    /(?<![A-Za-z0-9_-])(style\s*=\s*)(?:"([^"]*)"|'([^']*)')/gu,
    (_full, prefix: string, doubleVal: string | undefined, singleVal: string | undefined) => {
      const quote = doubleVal !== undefined ? '"' : "'";
      const body = decodeXmlEntities(doubleVal ?? singleVal ?? '');
      const updated = body.replace(
        CSS_FONT_FAMILY_DECL_RE,
        (_m, declPrefix: string, val: string) => {
          const next = appendCjkFallbackTokens(val, includeLatinElements);
          const safe = quote === '"' ? next.replace(/"/gu, "'") : next.replace(/'/gu, '"');
          return `${declPrefix}${safe}`;
        },
      );
      const safeAttr = quote === '"' ? updated.replace(/"/gu, '&quot;') : updated.replace(/'/gu, '&#39;');
      return `${prefix}${quote}${safeAttr}${quote}`;
    },
  );
  result = result.replace(
    /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/giu,
    (_full, open: string, cssBody: string, close: string) => {
      const updated = decodeXmlEntities(cssBody).replace(
        CSS_FONT_FAMILY_DECL_RE,
        (_m, declPrefix: string, val: string) => `${declPrefix}${appendCjkFallbackTokens(val, includeLatinElements)}`,
      );
      return `${open}${updated}${close}`;
    },
  );
  return result;
}

export class CoreFontService {
  constructor(private readonly assetOptions: FontAssetOptions = {}) {}

  async listFonts(options?: {
    readonly includeSystem?: boolean | null;
    readonly refresh?: boolean | null;
  }): Promise<ListFontsResult> {
    const manifest = await loadBundledFontManifest(this.assetOptions);
    const bundled = manifest.map(toPublicEntry);
    const includeSystem = options?.includeSystem !== false;
    if (!includeSystem) {
      return {fonts: bundled};
    }

    const knownKeys = new Set<string>();
    for (const entry of manifest) {
      knownKeys.add(entry.family.toLowerCase());
      for (const alias of entry.aliases) {
        knownKeys.add(alias.toLowerCase());
      }
    }

    const systemFamilies = await listSystemFontFamilies({refresh: options?.refresh === true});
    const systemEntries: FontFamilyEntry[] = [];
    for (const family of systemFamilies) {
      if (knownKeys.has(family.toLowerCase())) continue;
      const escaped = family.replace(/\\/gu, '\\\\').replace(/'/gu, "\\'");
      systemEntries.push({
        family,
        displayName: family,
        category: 'system',
        source: 'system',
        cssStack: `'${escaped}', sans-serif`,
        aliases: [],
      });
    }

    return {fonts: [...bundled, ...systemEntries]};
  }

  async fontFaceCss(options?: {
    readonly families?: readonly string[] | null;
    readonly mode?: FontFaceCssMode | null;
  }): Promise<FontFaceCssResult> {
    const manifest = await loadBundledFontManifest(this.assetOptions);
    const mode: FontFaceCssMode = options?.mode ?? 'url';
    const requested = options?.families;

    let targets: BundledFontManifestEntry[];
    if (requested && requested.length > 0) {
      const resolved: BundledFontManifestEntry[] = [];
      const seen = new Set<string>();
      for (const name of requested) {
        const entry = resolveBundledFont(name, manifest);
        if (entry && !seen.has(entry.family)) {
          seen.add(entry.family);
          resolved.push(entry);
        }
      }
      targets = resolved;
    } else {
      targets = mode === 'data-uri'
        ? manifest.filter(entry => entry.embeddableInSvg)
        : [...manifest];
    }

    const rules: string[] = [];
    const loadedFamilies: string[] = [];
    for (const entry of targets) {
      const familyRules: string[] = [];
      for (const face of entry.faces) {
        if (mode === 'url') {
          familyRules.push(formatFontFaceRule(entry.family, face, face.assetPath));
          continue;
        }
        const bytes = await readFontFaceBytes(face, this.assetOptions);
        if (!bytes || bytes.byteLength === 0) continue;
        const dataUri = `data:${fontMimeType(face.format)};base64,${Buffer.from(bytes).toString('base64')}`;
        familyRules.push(formatFontFaceRule(entry.family, face, dataUri));
      }
      if (familyRules.length > 0) {
        loadedFamilies.push(entry.family);
        rules.push(...familyRules);
      }
    }

    return {css: rules.join('\n'), loadedFamilies};
  }

  async embedSvgFonts(options: {
    readonly svg: string;
    readonly families?: readonly string[] | null;
  }): Promise<EmbedSvgFontsResult> {
    if (typeof options.svg !== 'string' || options.svg.trim().length === 0) {
      throw new FontCommandError('FONT_EMBED_INPUT_INVALID', 'SVG 输入不能为空');
    }
    if (Buffer.byteLength(options.svg, 'utf8') > MAX_SVG_FONT_EMBED_BYTES) {
      throw new FontCommandError('FONT_EMBED_INPUT_TOO_LARGE', '输入 SVG 大小超过 16 MiB 上限');
    }
    const manifest = await loadBundledFontManifest(this.assetOptions);
    let normalizedSvg = normalizeSvgFontFamilies(options.svg, manifest);
    const {matched} = extractSvgReferencedFontFamilies(normalizedSvg, manifest);

    const targets = [...matched];
    const seen = new Set(targets.map(item => item.family));
    if (options.families) {
      for (const name of options.families) {
        const entry = resolveBundledFont(name, manifest);
        if (entry && !seen.has(entry.family)) {
          seen.add(entry.family);
          targets.push(entry);
        }
      }
    }

    const rules: string[] = [];
    const embeddedFamilies: string[] = [];
    const skippedFamilies: string[] = [];

    for (const entry of targets) {
      // Never embed multi-megabyte CJK binaries into exported SVG strings; rely on OS CJK fallback stack.
      if (!entry.embeddableInSvg) {
        skippedFamilies.push(entry.family);
        continue;
      }
      const faces = selectFacesForSvg(entry, normalizedSvg);
      const entryRules: string[] = [];
      for (const face of faces) {
        const bytes = await readFontFaceBytes(face, this.assetOptions);
        if (!bytes || bytes.byteLength === 0) continue;
        const dataUri = `data:${fontMimeType(face.format)};base64,${Buffer.from(bytes).toString('base64')}`;
        entryRules.push(formatFontFaceRule(entry.family, face, dataUri));
      }
      if (entryRules.length > 0) {
        embeddedFamilies.push(entry.family);
        rules.push(...entryRules);
      } else {
        skippedFamilies.push(entry.family);
      }
    }

    const hasCjk = containsCjkCharacters(normalizedSvg);
    if (skippedFamilies.length > 0 || hasCjk) {
      normalizedSvg = ensureCjkFallbackInSvg(normalizedSvg, hasCjk);
    }

    const finalSvg = rules.length > 0 ? injectSvgFontFaces(normalizedSvg, rules.join('\n')) : normalizedSvg;
    if (Buffer.byteLength(finalSvg, 'utf8') > MAX_SVG_FONT_EMBED_BYTES) {
      throw new FontCommandError('FONT_EMBED_OUTPUT_TOO_LARGE', '嵌入字体后的 SVG 大小超过 16 MiB 上限');
    }
    return {
      svg: finalSvg,
      embeddedFamilies,
      skippedFamilies,
    };
  }
}

function serviceForContext(context: FontCommandContext): CoreFontService {
  return new CoreFontService({
    app: context.application ?? null,
    assetResolver: context.fontAssets ?? null,
  });
}

export function coreListFonts(
  context: FontCommandContext,
  includeSystem?: boolean | null,
  refresh?: boolean | null,
): Promise<ListFontsResult> {
  return serviceForContext(context).listFonts({includeSystem: includeSystem ?? null, refresh: refresh ?? null});
}

export function coreFontFaceCss(
  context: FontCommandContext,
  families?: readonly string[] | null,
  mode?: FontFaceCssMode | null,
): Promise<FontFaceCssResult> {
  return serviceForContext(context).fontFaceCss({families: families ?? null, mode: mode ?? null});
}

export function coreEmbedSvgFonts(
  context: FontCommandContext,
  svg: string,
  families?: readonly string[] | null,
): Promise<EmbedSvgFontsResult> {
  return serviceForContext(context).embedSvgFonts({svg, families: families ?? null});
}
