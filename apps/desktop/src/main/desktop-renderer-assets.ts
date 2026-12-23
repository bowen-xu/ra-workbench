import path from 'node:path';
import {pathToFileURL} from 'node:url';

const MIME_OVERRIDES: Readonly<Record<string, string>> = {
  '.wasm': 'application/wasm',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

export function desktopRendererAssetMimeType(filePath: string): string | undefined {
  return MIME_OVERRIDES[path.extname(filePath).toLowerCase()];
}

/**
 * Serve a static renderer asset from `rendererRoot` over `ra-workbench://app/`,
 * preserving path-traversal checks and guaranteeing accurate MIME types for
 * WebAssembly (`.wasm`) and ES module (`.js`/`.mjs`) files when `net.fetch`
 * reads `file://` URLs.
 */
export async function serveDesktopRendererAsset(
  rendererRoot: string,
  request: Request,
  fetchFile: (url: string) => Promise<Response>,
): Promise<Response> {
  const url = new URL(request.url);
  const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
  const resolved = path.resolve(rendererRoot, relative);
  if (url.hostname !== 'app' || !resolved.startsWith(rendererRoot + path.sep)) {
    return new Response('DESKTOP_RESOURCE_DENIED', {status: 403});
  }
  const response = await fetchFile(pathToFileURL(resolved).href);
  const requiredMime = desktopRendererAssetMimeType(resolved);
  if (requiredMime === undefined || !response.ok) return response;
  const currentMime = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  const expectedBaseMime = requiredMime.split(';', 1)[0]!;
  if (currentMime === expectedBaseMime) return response;
  const headers = new Headers(response.headers);
  headers.set('content-type', requiredMime);
  return new Response(response.body, {status: response.status, statusText: response.statusText, headers});
}
