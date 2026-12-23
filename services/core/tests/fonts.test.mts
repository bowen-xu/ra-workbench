import {access, mkdir, mkdtemp, readFile, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import {rasterizeSvgToPng} from '../src/agent/tmp-files.mts';
import {dispatchCoreCommand} from '../src/app/command-dispatch.mts';
import type {CommandContext} from '../src/app/command-context.mts';
import {NodeApplicationHandle} from '../src/runtime/app-handle.mts';
import {RuntimeEvents} from '../src/runtime-events.mts';
import {
  CoreFontService,
  ensureProcessFontsRegistered,
  normalizeSvgFontFamilies,
  resolveFontFaceFilePath,
} from '../src/fonts/index.mts';

function createTestApp(root: string): NodeApplicationHandle {
  return new NodeApplicationHandle({
    identifier: 'com.bowenxu.research-assistant',
    version: '0.8.13',
    isDebugBuild: false,
    usesDevelopmentData: false,
    paths: {
      data: path.join(root, 'data'),
      configuration: path.join(root, 'config'),
      cache: path.join(root, 'cache'),
      home: root,
      resources: root,
      development: root,
    },
    runtimeEvents: new RuntimeEvents(() => undefined),
  });
}

function createCommandContext(
  app: NodeApplicationHandle,
  fontAssets?: CommandContext['fontAssets'],
): CommandContext {
  const unavailable = (): never => {
    throw new Error('TEST_UNEXPECTED_PORT');
  };
  return {
    application: app,
    webview: {
      resources: {entries: () => [][Symbol.iterator](), add: () => 1, get: () => undefined, take: () => undefined},
      windowResources: {entries: () => [][Symbol.iterator](), add: () => 1, get: () => undefined, take: () => undefined},
    },
    updates: {check: unavailable, emit: unavailable, restart: unavailable},
    dictionary: {get: unavailable},
    download: {downloadDirectory: unavailable},
    noteExport: {assetResolver: unavailable},
    ...(fontAssets ? {fontAssets} : {}),
    confirmQuit: unavailable,
  };
}

describe('Core Multi-Font Registry, Process Registration & Commands', () => {
  const cleanupDirs: string[] = [];

  afterEach(async () => {
    delete process.env.RA_CORE_FONTS_DIR;
    for (const dir of cleanupDirs.splice(0)) {
      await rm(dir, {recursive: true, force: true});
    }
  });

  it('lists all 13 bundled Latin/Math families plus ResearchAssistantSans alias and OS system fonts', async () => {
    const service = new CoreFontService();
    const bundledOnly = await service.listFonts({includeSystem: false});
    const bundledFamilies = bundledOnly.fonts.map(item => item.family);

    for (const expected of [
      'Carlito',
      'Arimo',
      'Inter',
      'Roboto',
      'Source Sans Pro',
      'DejaVu Sans',
      'TeX Gyre Heros',
      'Latin Modern Sans',
      'Tinos',
      'TeX Gyre Termes',
      'Latin Modern Roman',
      'Inconsolata',
      'STIX Two Math',
      'ResearchAssistantSans',
    ]) {
      expect(bundledFamilies).toContain(expected);
    }
    expect(bundledOnly.fonts.every(item => item.source === 'bundled')).toBe(true);

    const all = await service.listFonts({includeSystem: true});
    if (process.platform === 'darwin') {
      const systemFonts = all.fonts.filter(item => item.source === 'system');
      expect(systemFonts.length).toBeGreaterThan(10);
      expect(systemFonts.some(item => item.family.startsWith('.'))).toBe(false);
    }
  });

  it('registers bundled fonts into process CoreText and differentiates Carlito vs Tinos vs Arimo in sharp PNG output', async () => {
    const reg = await ensureProcessFontsRegistered();
    expect(reg.totalRegisteredPaths).toBeGreaterThanOrEqual(40);

    const render = async (fontFamily: string): Promise<Uint8Array> => {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="90" viewBox="0 0 320 90"><rect width="320" height="90" fill="#ffffff"/><text x="20" y="56" font-size="34" fill="#111111" font-family="${fontFamily}">Hello Rg12</text></svg>`;
      const png = await rasterizeSvgToPng(Buffer.from(svg, 'utf8'), 640);
      expect(png).not.toBeNull();
      expect(Buffer.from(png!.subarray(0, 8)).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
      return png!;
    };

    const [carlito, tinos, arimo, prefixedCarlito] = await Promise.all([
      render('Carlito'),
      render('Tinos'),
      render('Arimo'),
      render('LegacySource-Carlito'),
    ]);

    expect(Buffer.from(carlito).equals(Buffer.from(tinos))).toBe(false);
    expect(Buffer.from(tinos).equals(Buffer.from(arimo))).toBe(false);
    expect(Buffer.from(carlito).equals(Buffer.from(arimo))).toBe(false);
    expect(Buffer.from(prefixedCarlito).equals(Buffer.from(carlito))).toBe(true);
  });

  it('normalizes legacy subset prefixes and selectively embeds only referenced Latin/Math fonts (never ResearchAssistantSans)', async () => {
    const service = new CoreFontService();
    const svg = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200">',
      '<text x="10" y="30" font-family="ABCDEF+Calibri">Metric Sans</text>',
      '<text x="10" y="70" font-family="CustomSource-STIXTwoMath">∑αβ</text>',
      '<text x="10" y="110" font-family="Noto Sans SC">中文标签</text>',
      '</svg>',
    ].join('');

    const normalized = normalizeSvgFontFamilies(svg);
    expect(normalized).toContain('font-family="Carlito, Calibri"');
    expect(normalized).toContain("font-family=\"'STIX Two Math', STIXTwoMath\"");
    expect(normalized).toContain("font-family=\"ResearchAssistantSans, 'Noto Sans SC'\"");

    const embedded = await service.embedSvgFonts({svg});
    expect(embedded.embeddedFamilies).toContain('Carlito');
    expect(embedded.embeddedFamilies).toContain('STIX Two Math');
    expect(embedded.embeddedFamilies).not.toContain('ResearchAssistantSans');
    expect(embedded.embeddedFamilies).not.toContain('Tinos');
    expect(embedded.skippedFamilies).toContain('ResearchAssistantSans');
    expect(embedded.svg).toContain('<defs data-ra-embedded-fonts="true">');
    expect(embedded.svg).toContain("font-family: 'Carlito';");
    expect(embedded.svg).toContain('PingFang SC');
    // Verify 10.6 MB CJK fonts are NOT embedded.
    expect(Buffer.byteLength(embedded.svg, 'utf8')).toBeLessThan(3_500_000);

    // Idempotent re-embedding does not duplicate <defs data-ra-embedded-fonts="true">.
    const embeddedAgain = await service.embedSvgFonts({svg: embedded.svg});
    expect(embeddedAgain.svg.match(/data-ra-embedded-fonts="true"/gu)).toHaveLength(1);
  });

  it('dispatches core_list_fonts, core_font_face_css, and core_embed_svg_fonts commands and supports resolve-asset cache materialization', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'ra-core-fonts-cmd-'));
    cleanupDirs.push(tmpRoot);
    const app = createTestApp(tmpRoot);
    const ctx = createCommandContext(app);

    const listReply = await dispatchCoreCommand(ctx, 'req-1', 'core_list_fonts', Buffer.from('{"includeSystem":false}'));
    expect(listReply.ok).toBe(true);
    if (!listReply.ok || listReply.result.kind !== 'json') throw new Error('expected json');
    const listPayload = JSON.parse(Buffer.from(listReply.result.bytes).toString('utf8')) as {fonts: Array<{family: string}>};
    expect(listPayload.fonts.some(f => f.family === 'Carlito')).toBe(true);

    const cssReply = await dispatchCoreCommand(ctx, 'req-2', 'core_font_face_css', Buffer.from('{"families":["Inconsolata"],"mode":"url"}'));
    expect(cssReply.ok).toBe(true);
    if (!cssReply.ok || cssReply.result.kind !== 'json') throw new Error('expected json');
    const cssPayload = JSON.parse(Buffer.from(cssReply.result.bytes).toString('utf8')) as {css: string; loadedFamilies: string[]};
    expect(cssPayload.loadedFamilies).toEqual(['Inconsolata']);
    expect(cssPayload.css).toContain('/resources/fonts/Inconsolata-Regular.ttf');

    const emptyEmbedReply = await dispatchCoreCommand(ctx, 'req-3', 'core_embed_svg_fonts', Buffer.from('{"svg":"   "}'));
    expect(emptyEmbedReply.ok).toBe(false);
    if (emptyEmbedReply.ok || emptyEmbedReply.error.kind !== 'declared') throw new Error('expected declared error');
    expect(JSON.parse(Buffer.from(emptyEmbedReply.error.bytes).toString('utf8'))).toMatchObject({code: 'FONT_EMBED_INPUT_INVALID'});

    // Verify resolve-asset materialization to <appDataDirectory>/cache/fonts/ when disk directories lack the file.
    const emptyFontsDir = path.join(tmpRoot, 'empty-fonts');
    await mkdir(emptyFontsDir, {recursive: true});
    const realFontBytes = await readFile(path.resolve(__dirname, '../../../apps/web/public/resources/fonts/Inconsolata-Regular.ttf'));
    const materializedPath = await resolveFontFaceFilePath(
      {file: 'Inconsolata-Regular.ttf', assetPath: '/resources/fonts/Inconsolata-Regular.ttf'},
      {
        app,
        fontsDirOverride: emptyFontsDir,
        notePdfFontsDirOverride: emptyFontsDir,
        assetResolver: {
          async get(relative) {
            if (relative === 'resources/fonts/Inconsolata-Regular.ttf') {
              return {bytes: new Uint8Array(realFontBytes)};
            }
            return null;
          },
        },
      },
    );
    expect(materializedPath).toBe(path.join(app.appDataDirectory(), 'cache', 'fonts', 'fonts', 'Inconsolata-Regular.ttf'));
    await access(materializedPath!);
  });

  it('appends CJK fallbacks to Latin-named elements and <style> rules, ignores data-font-family, and enforces 16 MiB guard', async () => {
    const service = new CoreFontService();
    const svg = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120">',
      '<style>.lbl { font-family: Carlito, sans-serif; }</style>',
      '<text x="10" y="30" class="lbl" data-font-family="Tinos">中文标题</text>',
      '<text x="10" y="70" font-family="Carlito">混排中文</text>',
      '</svg>',
    ].join('');

    const embedded = await service.embedSvgFonts({svg});
    expect(embedded.embeddedFamilies).toEqual(['Carlito']);
    expect(embedded.embeddedFamilies).not.toContain('Tinos');
    expect(embedded.svg).toContain('data-font-family="Tinos"');
    expect(embedded.svg).toMatch(/\.lbl \{ font-family: Carlito, ResearchAssistantSans, .*PingFang SC.*sans-serif; \}/u);
    expect(embedded.svg).toMatch(/font-family="Carlito, ResearchAssistantSans, .*PingFang SC.*"/u);

    const oversizedSvg = `<svg xmlns="http://www.w3.org/2000/svg">${'a'.repeat(16 * 1024 * 1024 + 16)}</svg>`;
    await expect(service.embedSvgFonts({svg: oversizedSvg})).rejects.toMatchObject({code: 'FONT_EMBED_INPUT_TOO_LARGE'});
  });
});
