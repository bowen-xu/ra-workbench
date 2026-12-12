import { describe, expect, it } from "vitest";
import {
  PDFJS_ASSET_PREFIX,
  pdfJsDocumentResourceOptions,
  resolvePdfJsAssetUrl,
} from "./pdfJsResources";

describe("pdfJsResources", () => {
  it("resolves absolute asset URLs with trailing slashes for Electron ra-workbench:// origin", () => {
    const options = pdfJsDocumentResourceOptions("ra-workbench://app/index.html");
    expect(options).toEqual({
      wasmUrl: "ra-workbench://app/pdfjs/wasm/",
      cMapUrl: "ra-workbench://app/pdfjs/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "ra-workbench://app/pdfjs/standard_fonts/",
      iccUrl: "ra-workbench://app/pdfjs/iccs/",
    });
  });

  it("resolves absolute asset URLs for Vite dev/preview HTTP origins regardless of route depth", () => {
    const options = pdfJsDocumentResourceOptions("http://127.0.0.1:5173/reader/doc/123?page=2");
    expect(options.wasmUrl).toBe("http://127.0.0.1:5173/pdfjs/wasm/");
    expect(options.cMapUrl).toBe("http://127.0.0.1:5173/pdfjs/cmaps/");
    expect(options.cMapPacked).toBe(true);
    expect(options.standardFontDataUrl).toBe("http://127.0.0.1:5173/pdfjs/standard_fonts/");
    expect(options.iccUrl).toBe("http://127.0.0.1:5173/pdfjs/iccs/");
  });

  it("falls back to root-relative paths with trailing slashes when location is unavailable or about:blank", () => {
    expect(resolvePdfJsAssetUrl("wasm", undefined)).toBe(`${PDFJS_ASSET_PREFIX}/wasm/`);
    expect(resolvePdfJsAssetUrl("wasm", "")).toBe(`${PDFJS_ASSET_PREFIX}/wasm/`);
    expect(resolvePdfJsAssetUrl("wasm", "about:blank")).toBe(`${PDFJS_ASSET_PREFIX}/wasm/`);
    expect(resolvePdfJsAssetUrl("cmaps", "not a url")).toBe(`${PDFJS_ASSET_PREFIX}/cmaps/`);
  });
});
