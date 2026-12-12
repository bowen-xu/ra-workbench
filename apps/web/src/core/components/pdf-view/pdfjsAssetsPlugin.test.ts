// @vitest-environment node
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";
import {
  collectPdfjsAssetFiles,
  createPdfjsAssetsMiddleware,
  pdfjsAssetContentType,
  resolvePdfjsAssetFile,
  resolvePdfjsPackageRoot,
} from "../../../../pdfjsAssetsPlugin";

describe("pdfjsAssetsPlugin", () => {
  const pdfjsRoot = resolvePdfjsPackageRoot();

  it("collects JBIG2/OpenJPEG/QCMS WASM, CMap, StandardFont, and ICC assets from pdfjs-dist", async () => {
    const assets = await collectPdfjsAssetFiles(pdfjsRoot);
    const names = new Set(assets.map((entry) => entry.fileName));
    expect(names.has("pdfjs/wasm/jbig2.wasm")).toBe(true);
    expect(names.has("pdfjs/wasm/jbig2_nowasm_fallback.js")).toBe(true);
    expect(names.has("pdfjs/wasm/openjpeg.wasm")).toBe(true);
    expect(names.has("pdfjs/wasm/openjpeg_nowasm_fallback.js")).toBe(true);
    expect(names.has("pdfjs/wasm/qcms_bg.wasm")).toBe(true);
    expect(names.has("pdfjs/iccs/CGATS001Compat-v2-micro.icc")).toBe(true);
    expect([...names].some((name) => name.startsWith("pdfjs/cmaps/") && name.endsWith(".bcmap"))).toBe(true);
    expect([...names].some((name) => name.startsWith("pdfjs/standard_fonts/") && name.endsWith(".pfb"))).toBe(true);
  });

  it("maps asset extensions to accurate Content-Type values and blocks traversal", () => {
    expect(pdfjsAssetContentType("jbig2.wasm")).toBe("application/wasm");
    expect(pdfjsAssetContentType("jbig2_nowasm_fallback.js")).toBe("text/javascript; charset=utf-8");
    expect(resolvePdfjsAssetFile(pdfjsRoot, "/pdfjs/wasm/jbig2.wasm")).toMatch(/\/wasm\/jbig2\.wasm$/u);
    expect(resolvePdfjsAssetFile(pdfjsRoot, "/pdfjs/wasm/..%2Fpackage.json")).toBeUndefined();
    expect(resolvePdfjsAssetFile(pdfjsRoot, "/pdfjs/build/pdf.mjs")).toBeUndefined();
  });

  it("serves jbig2.wasm with application/wasm MIME type through the dev middleware", async () => {
    const middleware = createPdfjsAssetsMiddleware(pdfjsRoot);
    const headers = new Map<string, string>();
    let endedBody: Uint8Array | string | undefined;
    let statusCode = 0;
    const finished = new Promise<void>((resolve) => {
      const response = {
        get statusCode() { return statusCode; },
        set statusCode(value: number) { statusCode = value; },
        setHeader(name: string, value: string) { headers.set(name.toLowerCase(), String(value)); },
        end(body?: Uint8Array | string) { endedBody = body; resolve(); },
      } as unknown as ServerResponse;
      const next = vi.fn(() => resolve());
      middleware({ url: "/pdfjs/wasm/jbig2.wasm", method: "GET" } as IncomingMessage, response, next);
    });
    await finished;
    expect(statusCode).toBe(200);
    expect(headers.get("content-type")).toBe("application/wasm");
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(endedBody instanceof Uint8Array && endedBody.byteLength > 1000).toBe(true);
    // WebAssembly magic bytes: \0asm
    expect(Array.from((endedBody as Uint8Array).slice(0, 4))).toEqual([0x00, 0x61, 0x73, 0x6d]);
  });
});
