import {mkdir, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {loadBundledFontManifest, resolveFontFaceFilePath, type FontAssetOptions} from './assets.mts';

const KCT_FONT_MANAGER_SCOPE_PROCESS = 1;
const FR_PRIVATE = 0x10;

interface KoffiLibrary {
  func(signature: string): (...args: unknown[]) => unknown;
}

interface KoffiModule {
  load(libraryPath: string): KoffiLibrary;
}

export interface ProcessFontRegistrationResult {
  readonly registeredCount: number;
  readonly newlyRegisteredPaths: readonly string[];
  readonly totalRegisteredPaths: number;
}

const registeredPaths = new Set<string>();
let pendingRegistration: Promise<ProcessFontRegistrationResult> | null = null;
let linuxFontconfigDirKey = '';

function loadKoffi(): KoffiModule | null {
  try {
    const req = createRequire(import.meta.url);
    return req('koffi') as KoffiModule;
  } catch {
    try {
      const req = createRequire(path.resolve(process.cwd(), 'package.json'));
      return req('koffi') as KoffiModule;
    } catch {
      return null;
    }
  }
}

function escapeXml(value: string): string {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;');
}

function registerDarwinFonts(filePaths: readonly string[]): readonly string[] {
  const koffi = loadKoffi();
  if (!koffi) return [];
  try {
    const cf = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
    const ct = koffi.load('/System/Library/Frameworks/CoreText.framework/CoreText');
    const createUrl = cf.func('void* CFURLCreateFromFileSystemRepresentation(void*, uint8*, long, bool)') as (
      allocator: unknown,
      bytes: Uint8Array,
      len: number,
      isDirectory: boolean,
    ) => unknown;
    const registerFont = ct.func('bool CTFontManagerRegisterFontsForURL(void*, uint32, void*)') as (
      url: unknown,
      scope: number,
      errorOut: unknown,
    ) => boolean;
    const release = cf.func('void CFRelease(void*)') as (ref: unknown) => void;

    const registeredNow: string[] = [];
    for (const filePath of filePaths) {
      if (registeredPaths.has(filePath)) continue;
      const utf8 = Buffer.from(filePath, 'utf8');
      const cfUrl = createUrl(null, utf8, utf8.length, false);
      if (!cfUrl) continue;
      try {
        // CTFontManagerRegisterFontsForURL returns false if already registered in this process
        // (e.g. across test suites); track the path either way so we do not retry every call.
        registerFont(cfUrl, KCT_FONT_MANAGER_SCOPE_PROCESS, null);
        registeredPaths.add(filePath);
        registeredNow.push(filePath);
      } finally {
        release(cfUrl);
      }
    }
    return registeredNow;
  } catch {
    return [];
  }
}

function registerWindowsFonts(filePaths: readonly string[]): readonly string[] {
  const koffi = loadKoffi();
  if (!koffi) return [];
  try {
    const gdi32 = koffi.load('gdi32.dll');
    const addFont = gdi32.func('int AddFontResourceExW(uint8*, uint32, void*)') as (
      pathUtf16: Uint8Array,
      flags: number,
      reserved: unknown,
    ) => number;
    const registeredNow: string[] = [];
    for (const filePath of filePaths) {
      if (registeredPaths.has(filePath)) continue;
      const utf16 = Buffer.from(`${filePath}\0`, 'utf16le');
      const added = addFont(utf16, FR_PRIVATE, null);
      if (added > 0) {
        registeredPaths.add(filePath);
        registeredNow.push(filePath);
      }
    }
    return registeredNow;
  } catch {
    return [];
  }
}

async function registerLinuxFontconfig(filePaths: readonly string[], options: FontAssetOptions): Promise<readonly string[]> {
  const dirs = [...new Set(filePaths.map(filePath => path.dirname(filePath)))].sort();
  if (dirs.length === 0) return [];
  const nextKey = dirs.join('\n');
  if (nextKey !== linuxFontconfigDirKey) {
    const cacheDir = options.app
      ? path.join(options.app.appDataDirectory(), 'cache', 'fonts')
      : path.join(os.tmpdir(), 'ra-core-font-cache');
    await mkdir(cacheDir, {recursive: true});
    const configPath = path.join(cacheDir, 'fontconfig.conf');
    const xml = [
      '<?xml version="1.0"?>',
      '<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">',
      '<fontconfig>',
      '  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>',
      ...dirs.map(dir => `  <dir>${escapeXml(dir)}</dir>`),
      '</fontconfig>',
      '',
    ].join('\n');
    await writeFile(configPath, xml, 'utf8');
    process.env.FONTCONFIG_FILE = configPath;
    linuxFontconfigDirKey = nextKey;
  }
  const newlyRegistered: string[] = [];
  for (const filePath of filePaths) {
    if (!registeredPaths.has(filePath)) {
      registeredPaths.add(filePath);
      newlyRegistered.push(filePath);
    }
  }
  return newlyRegistered;
}

/** Lazily registers bundled Core fonts into the current process so `sharp` / Pango
 * (CoreText on macOS, fontconfig on Linux, GDI on Windows) resolves bundled fonts
 * without modifying OS-wide font directories. */
export async function ensureProcessFontsRegistered(
  options: FontAssetOptions = {},
): Promise<ProcessFontRegistrationResult> {
  if (pendingRegistration !== null) {
    return pendingRegistration;
  }
  const run = (async (): Promise<ProcessFontRegistrationResult> => {
    const manifest = await loadBundledFontManifest(options);
    const resolvedPaths: string[] = [];
    for (const entry of manifest) {
      for (const face of entry.faces) {
        const diskPath = await resolveFontFaceFilePath(face, options);
        if (diskPath !== null) resolvedPaths.push(diskPath);
      }
    }
    const pendingPaths = resolvedPaths.filter(filePath => !registeredPaths.has(filePath));
    if (pendingPaths.length === 0) {
      return {
        registeredCount: registeredPaths.size,
        newlyRegisteredPaths: [],
        totalRegisteredPaths: registeredPaths.size,
      };
    }
    let newlyRegisteredPaths: readonly string[] = [];
    if (process.platform === 'darwin') {
      newlyRegisteredPaths = registerDarwinFonts(pendingPaths);
    } else if (process.platform === 'win32') {
      newlyRegisteredPaths = registerWindowsFonts(pendingPaths);
    } else if (process.platform === 'linux') {
      newlyRegisteredPaths = await registerLinuxFontconfig(resolvedPaths, options);
    }
    return {
      registeredCount: registeredPaths.size,
      newlyRegisteredPaths,
      totalRegisteredPaths: registeredPaths.size,
    };
  })();
  pendingRegistration = run;
  try {
    return await run;
  } finally {
    if (pendingRegistration === run) pendingRegistration = null;
  }
}
