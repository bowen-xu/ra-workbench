import {constants} from 'node:fs';
import {access, mkdir, readFile, rename, stat, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {AppHandle} from '../runtime/app-handle.mts';
import {BUNDLED_FONT_MANIFEST, decodeFontManifest} from './catalog.mts';
import type {BundledFontManifestEntry, FontAssetResolver, FontFaceAsset} from './types.mts';

export interface FontAssetOptions {
  readonly app?: Pick<AppHandle, 'appDataDirectory' | 'resolveResource'> | null;
  readonly assetResolver?: FontAssetResolver | null;
  readonly fontsDirOverride?: string;
  readonly notePdfFontsDirOverride?: string;
}

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const SAFE_ASSET_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(?:ttf|otf|woff|woff2|json|txt|md)$/u;

async function isReadableDirectory(dirPath: string): Promise<boolean> {
  try {
    const info = await stat(dirPath);
    return info.isDirectory();
  } catch {
    return false;
  }
}

async function isReadableFile(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.R_OK);
    const info = await stat(filePath);
    return info.isFile();
  } catch {
    return false;
  }
}

function tryResolveAppResource(app: FontAssetOptions['app'], relative: string): string | null {
  if (!app) return null;
  try {
    return app.resolveResource(relative);
  } catch {
    return null;
  }
}

function dedupeCandidates(candidates: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const candidate of candidates) {
    if (!candidate || candidate.trim().length === 0) continue;
    const resolved = path.resolve(candidate);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      result.push(resolved);
    }
  }
  return result;
}

export async function resolveBundledFontDirectory(options: FontAssetOptions = {}): Promise<string | null> {
  const envDir = options.fontsDirOverride ?? process.env.RA_CORE_FONTS_DIR;
  if (envDir && envDir.trim().length > 0) {
    const resolved = path.resolve(envDir.trim());
    if (await isReadableDirectory(resolved)) return resolved;
  }
  const candidates = dedupeCandidates([
    tryResolveAppResource(options.app, 'renderer/resources/fonts'),
    tryResolveAppResource(options.app, 'apps/web/public/resources/fonts'),
    path.resolve(MODULE_DIR, '../../../../apps/web/public/resources/fonts'),
    path.resolve(MODULE_DIR, '../../../../../apps/web/public/resources/fonts'),
    path.resolve(MODULE_DIR, '../../../../renderer/resources/fonts'),
    path.resolve(MODULE_DIR, '../../../renderer/resources/fonts'),
    path.resolve(process.cwd(), 'apps/web/public/resources/fonts'),
    path.resolve(process.cwd(), 'ra-workbench/apps/web/public/resources/fonts'),
    path.resolve(process.cwd(), 'renderer/resources/fonts'),
  ]);
  for (const candidate of candidates) {
    if (await isReadableDirectory(candidate)) return candidate;
  }
  return null;
}

export async function resolveNotePdfFontsDirectory(
  options: FontAssetOptions = {},
  fontsDir?: string | null,
): Promise<string | null> {
  const envDir = options.notePdfFontsDirOverride ?? process.env.RA_CORE_NOTE_PDF_FONTS_DIR;
  if (envDir && envDir.trim().length > 0) {
    const resolved = path.resolve(envDir.trim());
    if (await isReadableDirectory(resolved)) return resolved;
  }
  const candidates = dedupeCandidates([
    fontsDir ? path.resolve(fontsDir, '../note-pdf-fonts') : null,
    tryResolveAppResource(options.app, 'renderer/resources/note-pdf-fonts'),
    tryResolveAppResource(options.app, 'apps/web/public/resources/note-pdf-fonts'),
    path.resolve(MODULE_DIR, '../../../../apps/web/public/resources/note-pdf-fonts'),
    path.resolve(MODULE_DIR, '../../../../../apps/web/public/resources/note-pdf-fonts'),
    path.resolve(MODULE_DIR, '../../../../renderer/resources/note-pdf-fonts'),
    path.resolve(MODULE_DIR, '../../../renderer/resources/note-pdf-fonts'),
    path.resolve(process.cwd(), 'apps/web/public/resources/note-pdf-fonts'),
    path.resolve(process.cwd(), 'ra-workbench/apps/web/public/resources/note-pdf-fonts'),
    path.resolve(process.cwd(), 'renderer/resources/note-pdf-fonts'),
  ]);
  for (const candidate of candidates) {
    if (await isReadableDirectory(candidate)) return candidate;
  }
  return null;
}

function parseAssetRelativePath(assetPath: string): {readonly dir: 'fonts' | 'note-pdf-fonts'; readonly file: string; readonly relative: string} | null {
  const normalized = assetPath.replace(/^\/+/u, '');
  if (normalized.startsWith('resources/fonts/')) {
    const file = normalized.slice('resources/fonts/'.length);
    if (!SAFE_ASSET_FILE_RE.test(file)) return null;
    return {dir: 'fonts', file, relative: normalized};
  }
  if (normalized.startsWith('resources/note-pdf-fonts/')) {
    const file = normalized.slice('resources/note-pdf-fonts/'.length);
    if (!SAFE_ASSET_FILE_RE.test(file)) return null;
    return {dir: 'note-pdf-fonts', file, relative: normalized};
  }
  return null;
}

function cacheDirectoryRoot(options: FontAssetOptions): string {
  if (options.app) {
    return path.join(options.app.appDataDirectory(), 'cache', 'fonts');
  }
  return path.join(os.tmpdir(), 'ra-core-font-cache');
}

async function materializeAssetToCache(
  parsed: {readonly dir: 'fonts' | 'note-pdf-fonts'; readonly file: string; readonly relative: string},
  options: FontAssetOptions,
): Promise<string | null> {
  const cacheBase = cacheDirectoryRoot(options);
  const targetDir = path.join(cacheBase, parsed.dir);
  const targetPath = path.join(targetDir, parsed.file);
  if (await isReadableFile(targetPath)) return targetPath;
  if (!options.assetResolver) return null;
  const resolved = await options.assetResolver.get(parsed.relative);
  if (!resolved || resolved.bytes.byteLength === 0) return null;
  await mkdir(targetDir, {recursive: true});
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmpPath, resolved.bytes);
  try {
    await rename(tmpPath, targetPath);
  } catch {
    // Another worker/call may have materialized the file concurrently.
    if (!(await isReadableFile(targetPath))) {
      await writeFile(targetPath, resolved.bytes);
    }
  }
  return (await isReadableFile(targetPath)) ? targetPath : null;
}

export async function resolveFontFaceFilePath(
  face: Pick<FontFaceAsset, 'file' | 'assetPath'>,
  options: FontAssetOptions = {},
): Promise<string | null> {
  const parsed = parseAssetRelativePath(face.assetPath);
  if (!parsed) return null;
  const fontsDir = await resolveBundledFontDirectory(options);
  if (parsed.dir === 'fonts') {
    if (fontsDir !== null) {
      const candidate = path.join(fontsDir, parsed.file);
      if (await isReadableFile(candidate)) return candidate;
    }
  } else {
    const notePdfDir = await resolveNotePdfFontsDirectory(options, fontsDir);
    if (notePdfDir !== null) {
      const candidate = path.join(notePdfDir, parsed.file);
      if (await isReadableFile(candidate)) return candidate;
    }
  }
  return materializeAssetToCache(parsed, options);
}

export async function readFontFaceBytes(
  face: Pick<FontFaceAsset, 'file' | 'assetPath'>,
  options: FontAssetOptions = {},
): Promise<Uint8Array | null> {
  const diskPath = await resolveFontFaceFilePath(face, options);
  if (diskPath !== null) {
    const buf = await readFile(diskPath);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const parsed = parseAssetRelativePath(face.assetPath);
  if (!parsed || !options.assetResolver) return null;
  const resolved = await options.assetResolver.get(parsed.relative);
  return resolved ? resolved.bytes : null;
}

export async function loadBundledFontManifest(options: FontAssetOptions = {}): Promise<readonly BundledFontManifestEntry[]> {
  const fontsDir = await resolveBundledFontDirectory(options);
  if (fontsDir !== null) {
    const manifestPath = path.join(fontsDir, 'manifest.json');
    if (await isReadableFile(manifestPath)) {
      try {
        const parsed = JSON.parse(await readFile(manifestPath, 'utf8')) as unknown;
        const decoded = decodeFontManifest(parsed);
        if (decoded !== null && decoded.length > 0) return decoded;
      } catch {
        // Fall through to asset resolver / built-in baseline manifest.
      }
    }
  }
  if (options.assetResolver) {
    try {
      const resolved = await options.assetResolver.get('resources/fonts/manifest.json');
      if (resolved) {
        const parsed = JSON.parse(new TextDecoder().decode(resolved.bytes)) as unknown;
        const decoded = decodeFontManifest(parsed);
        if (decoded !== null && decoded.length > 0) return decoded;
      }
    } catch {
      // Fall through to built-in baseline manifest.
    }
  }
  return BUNDLED_FONT_MANIFEST;
}
