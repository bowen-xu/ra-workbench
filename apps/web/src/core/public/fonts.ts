/** Shared Core multi-font catalog, CSS @font-face generation, and selective SVG font embedding. */
export {
  embedSvgFonts,
  getFontFaceCss,
  listFonts,
  resolveFontStack,
} from "../services/fontService";
export type {
  EmbedSvgFontsResult,
  FontCategory,
  FontFaceAsset,
  FontFaceCssMode,
  FontFaceCssOptions,
  FontFaceFormat,
  FontFaceStyle,
  FontFamilyEntry,
  FontSource,
  ListFontsOptions,
} from "../services/fontService";
