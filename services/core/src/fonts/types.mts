import {defineSerde, writeShape} from '@research-assistant/workbench-backend-sdk/serde';

export type FontCategory = 'sans' | 'serif' | 'mono' | 'math' | 'cjk' | 'system';
export type FontSource = 'bundled' | 'system';
export type FontFaceStyle = 'normal' | 'italic';
export type FontFaceFormat = 'truetype' | 'opentype' | 'woff' | 'woff2';
export type FontFaceCssMode = 'url' | 'data-uri';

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

export interface BundledFontManifestEntry {
  readonly family: string;
  readonly displayName: string;
  readonly category: Exclude<FontCategory, 'system'>;
  readonly cssStack: string;
  readonly aliases: readonly string[];
  readonly embeddableInSvg: boolean;
  readonly faces: readonly FontFaceAsset[];
}

export interface ListFontsResult {
  readonly fonts: readonly FontFamilyEntry[];
}

export interface FontFaceCssResult {
  readonly css: string;
  readonly loadedFamilies: readonly string[];
}

export interface EmbedSvgFontsResult {
  readonly svg: string;
  readonly embeddedFamilies: readonly string[];
  readonly skippedFamilies: readonly string[];
}

export interface FontAssetResolver {
  get(relativePath: string): Promise<{readonly bytes: Uint8Array} | null>;
}

export class FontCommandError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'FontCommandError';
  }

  toJSON(): {readonly code: string; readonly message: string} {
    return {code: this.code, message: this.message};
  }
}

export const FontFaceAssetSerde = defineSerde<FontFaceAsset>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    file: {shape: {kind: 'string'}},
    weight: {shape: {kind: 'u16'}},
    style: {shape: {kind: 'string'}},
    format: {shape: {kind: 'string'}},
    assetPath: {shape: {kind: 'string'}},
  },
});

export const FontFamilyEntrySerde = defineSerde<FontFamilyEntry>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    family: {shape: {kind: 'string'}},
    displayName: {shape: {kind: 'string'}},
    category: {shape: {kind: 'string'}},
    source: {shape: {kind: 'string'}},
    cssStack: {shape: {kind: 'string'}},
    aliases: {shape: {kind: 'array', item: {kind: 'string'}}},
    faces: {shape: {kind: 'option', item: {kind: 'array', item: FontFaceAssetSerde.shape}}, skipNone: true},
  },
});

export const ListFontsResultSerde = defineSerde<ListFontsResult>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    fonts: {shape: {kind: 'array', item: FontFamilyEntrySerde.shape}},
  },
});

export const FontFaceCssModeSerde = defineSerde<FontFaceCssMode>({
  kind: 'validated',
  shape: {kind: 'string'},
  validate(value: unknown): void {
    if (value !== 'url' && value !== 'data-uri') {
      throw new Error('FONT_FACE_CSS_MODE_INVALID');
    }
  },
});

export const FontFaceCssResultSerde = defineSerde<FontFaceCssResult>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    css: {shape: {kind: 'string'}},
    loadedFamilies: {shape: {kind: 'array', item: {kind: 'string'}}},
  },
});

export const EmbedSvgFontsResultSerde = defineSerde<EmbedSvgFontsResult>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    svg: {shape: {kind: 'string'}},
    embeddedFamilies: {shape: {kind: 'array', item: {kind: 'string'}}},
    skippedFamilies: {shape: {kind: 'array', item: {kind: 'string'}}},
  },
});

const fontErrorFields = {
  kind: 'struct',
  denyUnknown: false,
  fields: {
    code: {shape: {kind: 'string'}},
    message: {shape: {kind: 'string'}},
  },
} as const;

export const FontCommandErrorSerde = defineSerde<FontCommandError>({
  kind: 'custom',
  read() {
    throw new Error('FontCommandError is serialize-only');
  },
  write(value: unknown) {
    if (!(value instanceof FontCommandError)) {
      throw new TypeError('FontCommandError required');
    }
    return writeShape(fontErrorFields, value.toJSON());
  },
});
