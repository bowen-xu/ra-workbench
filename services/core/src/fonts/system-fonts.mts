import {execFile} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);
const KCF_STRING_ENCODING_UTF8 = 0x08000100;

interface KoffiLibrary {
  func(signature: string): (...args: unknown[]) => unknown;
}

interface KoffiModule {
  load(libraryPath: string): KoffiLibrary;
}

let cachedSystemFamilies: readonly string[] | null = null;
let pendingDiscovery: Promise<readonly string[]> | null = null;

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

function normalizeAndSortFamilies(rawNames: Iterable<string>): readonly string[] {
  const seen = new Map<string, string>();
  for (const raw of rawNames) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || trimmed.startsWith('.')) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) seen.set(key, trimmed);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'en', {sensitivity: 'base'}));
}

function discoverDarwinFonts(): readonly string[] {
  const koffi = loadKoffi();
  if (!koffi) return [];
  try {
    const cf = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
    const ct = koffi.load('/System/Library/Frameworks/CoreText.framework/CoreText');
    const copyFamilies = ct.func('void* CTFontManagerCopyAvailableFontFamilyNames()') as () => unknown;
    const getCount = cf.func('long CFArrayGetCount(void*)') as (array: unknown) => number;
    const getValue = cf.func('void* CFArrayGetValueAtIndex(void*, long)') as (array: unknown, index: number) => unknown;
    const getLength = cf.func('long CFStringGetLength(void*)') as (str: unknown) => number;
    const getMaxSize = cf.func('long CFStringGetMaximumSizeForEncoding(long, uint32)') as (len: number, enc: number) => number;
    const getCString = cf.func('bool CFStringGetCString(void*, uint8*, long, uint32)') as (
      str: unknown,
      buf: Uint8Array,
      bufSize: number,
      enc: number,
    ) => boolean;
    const release = cf.func('void CFRelease(void*)') as (ref: unknown) => void;

    const arrayRef = copyFamilies();
    if (!arrayRef) return [];
    const families: string[] = [];
    try {
      const count = getCount(arrayRef);
      for (let i = 0; i < count; i += 1) {
        const strRef = getValue(arrayRef, i);
        if (!strRef) continue;
        const len = getLength(strRef);
        const maxBytes = Math.max(16, getMaxSize(len, KCF_STRING_ENCODING_UTF8) + 1);
        const buffer = Buffer.alloc(maxBytes);
        if (getCString(strRef, buffer, maxBytes, KCF_STRING_ENCODING_UTF8)) {
          const nulIndex = buffer.indexOf(0);
          const decoded = buffer.subarray(0, nulIndex >= 0 ? nulIndex : buffer.length).toString('utf8');
          if (decoded.length > 0 && !decoded.startsWith('.')) {
            families.push(decoded);
          }
        }
      }
    } finally {
      release(arrayRef);
    }
    return normalizeAndSortFamilies(families);
  } catch {
    return [];
  }
}

async function discoverLinuxFonts(): Promise<readonly string[]> {
  try {
    const {stdout} = await execFileAsync('fc-list', [':', 'family'], {timeout: 5000, maxBuffer: 4 * 1024 * 1024});
    const families: string[] = [];
    for (const line of stdout.split(/\r?\n/u)) {
      for (const part of line.split(',')) {
        const trimmed = part.trim();
        if (trimmed.length > 0) families.push(trimmed);
      }
    }
    return normalizeAndSortFamilies(families);
  } catch {
    return [];
  }
}

async function discoverWindowsFonts(): Promise<readonly string[]> {
  const families: string[] = [];
  try {
    const {stdout} = await execFileAsync(
      'reg',
      ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts'],
      {timeout: 5000, maxBuffer: 4 * 1024 * 1024},
    );
    for (const line of stdout.split(/\r?\n/u)) {
      const match = /^\s*(.+?)\s+REG_SZ\s+/u.exec(line);
      if (!match?.[1]) continue;
      const cleaned = match[1]
        .replace(/\s*\((?:TrueType|OpenType|All Res)\)\s*$/iu, '')
        .trim();
      for (const part of cleaned.split(/\s*&\s*/u)) {
        const name = part.trim();
        if (name.length > 0) families.push(name);
      }
    }
  } catch {
    // Non-fatal fallback to scanning %WINDIR%\Fonts filenames.
    try {
      const winDir = process.env.WINDIR || 'C:\\Windows';
      const entries = await readdir(path.join(winDir, 'Fonts'));
      for (const entry of entries) {
        if (/\.(?:ttf|otf|ttc)$/iu.test(entry)) {
          families.push(entry.replace(/\.(?:ttf|otf|ttc)$/iu, ''));
        }
      }
    } catch {
      return [];
    }
  }
  return normalizeAndSortFamilies(families);
}

export async function listSystemFontFamilies(options?: {readonly refresh?: boolean}): Promise<readonly string[]> {
  if (!options?.refresh && cachedSystemFamilies !== null) {
    return cachedSystemFamilies;
  }
  if (!options?.refresh && pendingDiscovery !== null) {
    return pendingDiscovery;
  }
  const run = (async (): Promise<readonly string[]> => {
    let result: readonly string[];
    if (process.platform === 'darwin') {
      result = discoverDarwinFonts();
    } else if (process.platform === 'linux') {
      result = await discoverLinuxFonts();
    } else if (process.platform === 'win32') {
      result = await discoverWindowsFonts();
    } else {
      result = [];
    }
    cachedSystemFamilies = result;
    return result;
  })();
  pendingDiscovery = run;
  try {
    return await run;
  } finally {
    if (pendingDiscovery === run) pendingDiscovery = null;
  }
}

export function clearSystemFontCache(): void {
  cachedSystemFamilies = null;
}
