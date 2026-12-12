import fs from "node:fs";
import fsp from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import type { Plugin } from "vite";

export const PDFJS_ASSET_URL_PREFIX = "/pdfjs/";
export const PDFJS_ASSET_DIRECTORIES = ["wasm", "cmaps", "standard_fonts", "iccs"] as const;

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".wasm": "application/wasm",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".bcmap": "application/octet-stream",
  ".pfb": "application/octet-stream",
  ".icc": "application/octet-stream",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

export function pdfjsAssetContentType(filePath: string): string {
  const extension = path.extname(filePath).toLowerCase();
  return MIME_BY_EXTENSION[extension] ?? "application/octet-stream";
}

export function resolvePdfjsPackageRoot(fromUrl: string = import.meta.url): string {
  const require = createRequire(fromUrl);
  return path.dirname(require.resolve("pdfjs-dist/package.json"));
}

export function resolvePdfjsAssetFile(pdfjsRoot: string, requestUrl: string): string | undefined {
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(requestUrl, "http://127.0.0.1").pathname);
  } catch {
    return undefined;
  }
  if (!pathname.startsWith(PDFJS_ASSET_URL_PREFIX)) return undefined;
  const relative = pathname.slice(PDFJS_ASSET_URL_PREFIX.length);
  const slashIndex = relative.indexOf("/");
  if (slashIndex <= 0) return undefined;
  const directory = relative.slice(0, slashIndex);
  if (!(PDFJS_ASSET_DIRECTORIES as readonly string[]).includes(directory)) return undefined;
  const subPath = relative.slice(slashIndex + 1);
  if (subPath.length === 0) return undefined;
  const directoryRoot = path.resolve(pdfjsRoot, directory);
  const resolved = path.resolve(directoryRoot, subPath);
  if (!resolved.startsWith(directoryRoot + path.sep)) return undefined;
  return resolved;
}

export async function collectPdfjsAssetFiles(
  pdfjsRoot: string,
): Promise<readonly { readonly fileName: string; readonly sourcePath: string }[]> {
  const collected: { readonly fileName: string; readonly sourcePath: string }[] = [];
  async function walk(directoryRoot: string, prefix: string): Promise<void> {
    if (!fs.existsSync(directoryRoot)) return;
    const entries = await fsp.readdir(directoryRoot, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const fullPath = path.join(directoryRoot, entry.name);
      const nextPrefix = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        await walk(fullPath, nextPrefix);
      } else if (entry.isFile()) {
        collected.push({ fileName: nextPrefix, sourcePath: fullPath });
      }
    }
  }
  for (const directory of PDFJS_ASSET_DIRECTORIES) {
    await walk(path.join(pdfjsRoot, directory), `pdfjs/${directory}`);
  }
  return collected;
}

export function createPdfjsAssetsMiddleware(pdfjsRoot: string) {
  return (request: IncomingMessage, response: ServerResponse, next: (error?: unknown) => void): void => {
    const url = request.url;
    if (url === undefined || !url.startsWith(PDFJS_ASSET_URL_PREFIX)) {
      next();
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.statusCode = 405;
      response.end();
      return;
    }
    const target = resolvePdfjsAssetFile(pdfjsRoot, url);
    if (target === undefined) {
      response.statusCode = 403;
      response.end("PDFJS_ASSET_DENIED");
      return;
    }
    void fsp.readFile(target).then(
      (bytes) => {
        response.statusCode = 200;
        response.setHeader("Content-Type", pdfjsAssetContentType(target));
        response.setHeader("Content-Length", String(bytes.byteLength));
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.end(request.method === "HEAD" ? undefined : bytes);
      },
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" || error.code === "EISDIR") {
          response.statusCode = 404;
          response.end("PDFJS_ASSET_NOT_FOUND");
          return;
        }
        next(error);
      },
    );
  };
}

/**
 * Exposes `pdfjs-dist` runtime assets (`wasm/`, `cmaps/`, `standard_fonts/`, `iccs/`)
 * under `/pdfjs/` in both Vite dev/preview servers and production builds.
 */
export function pdfjsAssetsPlugin(pdfjsRoot: string = resolvePdfjsPackageRoot()): Plugin {
  return {
    name: "workbench-pdfjs-assets",
    configureServer(server) {
      server.middlewares.use(createPdfjsAssetsMiddleware(pdfjsRoot));
    },
    configurePreviewServer(server) {
      server.middlewares.use(createPdfjsAssetsMiddleware(pdfjsRoot));
    },
    async generateBundle() {
      const assets = await collectPdfjsAssetFiles(pdfjsRoot);
      for (const asset of assets) {
        const source = await fsp.readFile(asset.sourcePath);
        this.emitFile({
          type: "asset",
          fileName: asset.fileName,
          source,
        });
      }
    },
  };
}
