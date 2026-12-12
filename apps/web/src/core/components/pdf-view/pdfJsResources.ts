export const PDFJS_ASSET_PREFIX = "/pdfjs";

export type PdfJsAssetDirectory = "wasm" | "cmaps" | "standard_fonts" | "iccs";

export interface PdfJsDocumentResourceOptions {
  readonly wasmUrl: string;
  readonly cMapUrl: string;
  readonly cMapPacked: true;
  readonly standardFontDataUrl: string;
  readonly iccUrl: string;
}

/**
 * Resolve a PDF.js runtime asset directory URL with a guaranteed trailing slash.
 *
 * When a valid document base URL is available (for example `ra-workbench://app/index.html`
 * in Electron or `http://127.0.0.1:5173/...` in Vite preview), resolving against it yields
 * an absolute URL so the PDF.js Worker (whose own script lives under `/assets/`) never
 * resolves `wasmUrl` or `iccUrl` relative to `/assets/`.
 */
export function resolvePdfJsAssetUrl(
  directory: PdfJsAssetDirectory,
  baseHref: string | undefined = globalThis.location?.href,
): string {
  const pathname = `${PDFJS_ASSET_PREFIX}/${directory}/`;
  if (typeof baseHref === "string" && baseHref.length > 0 && baseHref !== "about:blank") {
    try {
      const resolved = new URL(pathname, baseHref);
      if (resolved.protocol !== "about:") {
        return resolved.href;
      }
    } catch {
      // Fall back to the root-relative path in non-URL environments.
    }
  }
  return pathname;
}

export function pdfJsDocumentResourceOptions(
  baseHref: string | undefined = globalThis.location?.href,
): PdfJsDocumentResourceOptions {
  return {
    wasmUrl: resolvePdfJsAssetUrl("wasm", baseHref),
    cMapUrl: resolvePdfJsAssetUrl("cmaps", baseHref),
    cMapPacked: true,
    standardFontDataUrl: resolvePdfJsAssetUrl("standard_fonts", baseHref),
    iccUrl: resolvePdfJsAssetUrl("iccs", baseHref),
  };
}
