import {realpath, stat} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import type {AssetValue} from '../../../../services/core/src/app/electron-protocol.mjs';
import {developmentRendererOrigin} from './development-renderer.js';

export interface ResolveCoreHostAssetOptions {
  readonly requestPath: string;
  readonly assetRoot: string;
  readonly rendererServer?: string;
  readonly fetchResource: (url: string, init?: RequestInit) => Promise<Response>;
}

function isErrorCode(cause: unknown, code: string): boolean {
  return cause instanceof Error && 'code' in cause && cause.code === code;
}

function isHtmlAssetPath(normalizedPath: string): boolean {
  return /\.(?:html?|xhtml)$/iu.test(normalizedPath);
}

/**
 * Resolve an immutable static renderer asset for Core commands (`dictionary`,
 * `fontAssets`, `noteExport`).
 *
 * - In development (`rendererServer` set), assets live in the Vite dev server
 *   (`apps/web/public/*` etc.) rather than `<generation>/renderer`, so requests
 *   proxy strictly to the loopback Vite origin without forwarding credentials
 *   or accepting SPA HTML fallbacks for missing non-HTML assets.
 * - In packaged builds, assets are resolved strictly inside `assetRoot` with
 *   symlink containment checks; missing roots or missing files return `null`.
 */
export async function resolveCoreHostAsset(options: ResolveCoreHostAssetOptions): Promise<AssetValue | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(options.requestPath);
  } catch {
    throw new Error('CORE_ASSET_PATH_DENIED');
  }
  if (!decoded.startsWith('/') || decoded.includes('\0') || decoded.includes('\\') || decoded.split('/').includes('..')) {
    throw new Error('CORE_ASSET_PATH_DENIED');
  }
  const normalized = decoded === '/' ? '/index.html' : decoded;

  if (options.rendererServer !== undefined) {
    const target = new URL(developmentRendererOrigin(options.rendererServer));
    target.pathname = normalized;
    const accept = isHtmlAssetPath(normalized) ? 'text/html' : 'application/octet-stream';
    const response = await options.fetchResource(target.href, {
      method: 'GET',
      redirect: 'error',
      headers: {accept},
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`CORE_ASSET_READ_FAILED: HTTP ${response.status}`);
    const contentType = response.headers.get('content-type') ?? 'application/octet-stream';
    const baseMime = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
    // Vite's SPA fallback may rewrite unknown paths to index.html; never treat an HTML fallback as a JSON/font/binary asset.
    if (!isHtmlAssetPath(normalized) && baseMime === 'text/html') return null;
    return {
      bytes: new Uint8Array(await response.arrayBuffer()),
      mimeType: contentType,
      cspHeader: response.headers.get('content-security-policy'),
    };
  }

  let root: string;
  try {
    root = await realpath(options.assetRoot);
  } catch (cause) {
    if (isErrorCode(cause, 'ENOENT') || isErrorCode(cause, 'ENOTDIR')) return null;
    throw cause;
  }
  const candidate = path.resolve(root, '.' + normalized);
  if (!candidate.startsWith(root + path.sep)) throw new Error('CORE_ASSET_PATH_DENIED');
  let file: string;
  try {
    file = await realpath(candidate);
  } catch (cause) {
    if (isErrorCode(cause, 'ENOENT') || isErrorCode(cause, 'ENOTDIR')) return null;
    throw cause;
  }
  if (!file.startsWith(root + path.sep)) throw new Error('CORE_ASSET_PATH_DENIED');
  const metadata = await stat(file);
  if (!metadata.isFile()) return null;
  // Reuse the same Chromium file loader as the desktop shell, including MIME
  // detection. The controlled physical path is checked before any file read.
  const response = await options.fetchResource(pathToFileURL(file).href);
  if (!response.ok) throw new Error(`CORE_ASSET_READ_FAILED: HTTP ${response.status}`);
  return {
    bytes: new Uint8Array(await response.arrayBuffer()),
    mimeType: response.headers.get('content-type') ?? 'application/octet-stream',
    cspHeader: response.headers.get('content-security-policy'),
  };
}
