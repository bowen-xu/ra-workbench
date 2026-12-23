import {mkdir, mkdtemp, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {describe, expect, it, vi} from 'vitest';
import {resolveCoreHostAsset} from '../src/main/core-host-assets.js';

describe('resolveCoreHostAsset', () => {
  it('proxies dictionary and static assets through Vite in desktop development even when assetRoot does not exist', async () => {
    const missingAssetRoot = path.join(tmpdir(), `ra-missing-renderer-${Date.now()}`);
    const payload = JSON.stringify({format: 1, schema: 'entry-tuples-v1'});
    const fetchResource = vi.fn(async () => new Response(payload, {
      status: 200,
      headers: {'content-type': 'application/json; charset=utf-8'},
    }));

    const asset = await resolveCoreHostAsset({
      requestPath: '/dictionary/ecdict-v2/manifest.json',
      assetRoot: missingAssetRoot,
      rendererServer: 'http://127.0.0.1:5173',
      fetchResource,
    });

    expect(fetchResource).toHaveBeenCalledWith(
      'http://127.0.0.1:5173/dictionary/ecdict-v2/manifest.json',
      expect.objectContaining({
        method: 'GET',
        redirect: 'error',
        headers: {accept: 'application/octet-stream'},
      }),
    );
    expect(asset).not.toBeNull();
    expect(new TextDecoder().decode(asset!.bytes)).toBe(payload);
    expect(asset!.mimeType).toBe('application/json; charset=utf-8');
  });

  it('returns null on 404 or Vite SPA HTML fallback for missing non-HTML assets in development', async () => {
    const notFoundFetch = vi.fn(async () => new Response('Not Found', {status: 404}));
    expect(await resolveCoreHostAsset({
      requestPath: '/dictionary/ecdict-v2/manifest.json',
      assetRoot: '/nonexistent/renderer',
      rendererServer: 'http://127.0.0.1:5173',
      fetchResource: notFoundFetch,
    })).toBeNull();

    const spaFallbackFetch = vi.fn(async () => new Response('<!doctype html><html></html>', {
      status: 200,
      headers: {'content-type': 'text/html; charset=utf-8'},
    }));
    expect(await resolveCoreHostAsset({
      requestPath: '/dictionary/ecdict-v2/manifest.json',
      assetRoot: '/nonexistent/renderer',
      rendererServer: 'http://127.0.0.1:5173',
      fetchResource: spaFallbackFetch,
    })).toBeNull();
  });

  it('throws on non-404 HTTP errors in development and denies unsafe paths or origins', async () => {
    const errorFetch = vi.fn(async () => new Response('boom', {status: 500}));
    await expect(resolveCoreHostAsset({
      requestPath: '/dictionary/ecdict-v2/manifest.json',
      assetRoot: '/nonexistent/renderer',
      rendererServer: 'http://127.0.0.1:5173',
      fetchResource: errorFetch,
    })).rejects.toThrow('CORE_ASSET_READ_FAILED: HTTP 500');

    for (const badPath of ['/../etc/passwd', '/dictionary/%2e%2e/secret', '/dictionary\\manifest.json', '/bad\0path', 'relative.json', '/%E0%A4%A']) {
      await expect(resolveCoreHostAsset({
        requestPath: badPath,
        assetRoot: '/nonexistent/renderer',
        rendererServer: 'http://127.0.0.1:5173',
        fetchResource: errorFetch,
      })).rejects.toThrow('CORE_ASSET_PATH_DENIED');
    }

    await expect(resolveCoreHostAsset({
      requestPath: '/dictionary/ecdict-v2/manifest.json',
      assetRoot: '/nonexistent/renderer',
      rendererServer: 'https://example.com',
      fetchResource: errorFetch,
    })).rejects.toThrow('DESKTOP_DEV_SERVER_INVALID');
  });

  it('resolves packaged assets from assetRoot, returns null when root or file is absent, and blocks symlink escapes', async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), 'ra-core-host-assets-'));
    try {
      const missingRoot = path.join(workspace, 'does-not-exist');
      const fetchResource = vi.fn(async (url: string) => new Response(`fetched:${url}`, {
        status: 200,
        headers: {'content-type': 'application/json'},
      }));

      expect(await resolveCoreHostAsset({
        requestPath: '/dictionary/ecdict-v2/manifest.json',
        assetRoot: missingRoot,
        fetchResource,
      })).toBeNull();
      expect(fetchResource).not.toHaveBeenCalled();

      const assetRoot = path.join(workspace, 'renderer');
      const dictDir = path.join(assetRoot, 'dictionary/ecdict-v2');
      await mkdir(dictDir, {recursive: true});
      const manifestPath = path.join(dictDir, 'manifest.json');
      await writeFile(manifestPath, '{"format":1}');

      const outsideFile = path.join(workspace, 'secret.txt');
      await writeFile(outsideFile, 'secret');
      await symlink(outsideFile, path.join(dictDir, 'escape.json'));

      const resolved = await resolveCoreHostAsset({
        requestPath: '/dictionary/ecdict-v2/manifest.json',
        assetRoot,
        fetchResource,
      });
      expect(resolved).not.toBeNull();
      expect(new TextDecoder().decode(resolved!.bytes)).toContain('/dictionary/ecdict-v2/manifest.json');

      expect(await resolveCoreHostAsset({
        requestPath: '/dictionary/ecdict-v2/missing.json',
        assetRoot,
        fetchResource,
      })).toBeNull();

      expect(await resolveCoreHostAsset({
        requestPath: '/dictionary/ecdict-v2',
        assetRoot,
        fetchResource,
      })).toBeNull();

      await expect(resolveCoreHostAsset({
        requestPath: '/dictionary/ecdict-v2/escape.json',
        assetRoot,
        fetchResource,
      })).rejects.toThrow('CORE_ASSET_PATH_DENIED');
    } finally {
      await rm(workspace, {recursive: true, force: true});
    }
  });
});
