import {describe, expect, it, vi} from 'vitest';
import {
  desktopRendererAssetMimeType,
  serveDesktopRendererAsset,
} from '../src/main/desktop-renderer-assets.js';

describe('desktop-renderer-assets', () => {
  const rendererRoot = '/tmp/ra-workbench-renderer';

  it('overrides missing or generic Content-Type for .wasm and .js/.mjs files', async () => {
    const wasmBytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d]);
    const fetchFile = vi.fn(async () => new Response(wasmBytes, {
      status: 200,
      headers: {'content-type': 'application/octet-stream'},
    }));

    const response = await serveDesktopRendererAsset(
      rendererRoot,
      new Request('ra-workbench://app/pdfjs/wasm/jbig2.wasm'),
      fetchFile,
    );

    expect(fetchFile).toHaveBeenCalledWith('file:///tmp/ra-workbench-renderer/pdfjs/wasm/jbig2.wasm');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/wasm');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(wasmBytes);
  });

  it('normalizes fallback JS modules to text/javascript when file:// fetch omits Content-Type', async () => {
    const fetchFile = vi.fn(async () => new Response('export default () => ({});', {status: 200}));
    const response = await serveDesktopRendererAsset(
      rendererRoot,
      new Request('ra-workbench://app/pdfjs/wasm/jbig2_nowasm_fallback.js'),
      fetchFile,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(desktopRendererAssetMimeType('openjpeg_nowasm_fallback.js')).toBe('text/javascript; charset=utf-8');
  });

  it('denies non-app hosts and path traversal attempts without calling fetch', async () => {
    const fetchFile = vi.fn(async () => new Response('unexpected', {status: 200}));

    const wrongHost = await serveDesktopRendererAsset(
      rendererRoot,
      new Request('ra-workbench://evil/pdfjs/wasm/jbig2.wasm'),
      fetchFile,
    );
    const traversal = await serveDesktopRendererAsset(
      rendererRoot,
      new Request('ra-workbench://app/pdfjs/%2e%2e%2f%2e%2e%2fsecret.wasm'),
      fetchFile,
    );

    expect(wrongHost.status).toBe(403);
    expect(traversal.status).toBe(403);
    expect(fetchFile).not.toHaveBeenCalled();
  });

  it('serves bundled font extensions with valid font MIME types', async () => {
    const cases = [
      ['Carlito-Regular.ttf', 'font/ttf'],
      ['Inter-Regular.otf', 'font/otf'],
      ['sample.woff', 'font/woff'],
      ['sample.woff2', 'font/woff2'],
    ] as const;

    for (const [filename, expectedMime] of cases) {
      const bytes = new Uint8Array([0x00, 0x01, 0x00, 0x00]);
      const fetchFile = vi.fn(async () => new Response(bytes, {
        status: 200,
        headers: {'content-type': 'application/octet-stream'},
      }));
      const response = await serveDesktopRendererAsset(
        rendererRoot,
        new Request(`ra-workbench://app/resources/fonts/${filename}`),
        fetchFile,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe(expectedMime);
      expect(desktopRendererAssetMimeType(filename)).toBe(expectedMime);
    }
  });
});
