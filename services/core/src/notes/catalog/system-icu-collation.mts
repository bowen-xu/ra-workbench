/**
 * System ICU collation sort-key producer via `koffi`.
 *
 * Uses the OS-provided ICU C API (`ucol_open`, `ucol_close`, `ucol_getSortKey`,
 * `u_getVersion`) with locale `zh-CN-u-kn-true-ks-level1` to generate binary
 * sort keys directly in-process (~7 ms cold init, <0.002 ms per key, 0 external
 * extension cache, 0 extra bundle bytes).
 */
import {createRequire} from 'node:module';
import type {NoteCollation} from '@research-assistant/note-query';

const require = createRequire(import.meta.url);
const LOCALE_ID = 'zh-CN-u-kn-true-ks-level1';

interface KoffiModule {
  load(path: string): KoffiLibrary;
}
interface KoffiLibrary {
  func(signature: string): (...args: unknown[]) => unknown;
}
interface SystemIcuBindings {
  readonly icuVersion: string;
  readonly ucolOpen: (locale: string, statusOut: Int32Array) => unknown;
  readonly ucolClose: (collator: unknown) => void;
  readonly ucolGetSortKey: (
    collator: unknown,
    source: Uint16Array,
    sourceLength: number,
    result: Uint8Array,
    resultLength: number,
  ) => number;
}

const bindingCache = new Map<string, SystemIcuBindings>();

function platformLibraryCandidates(platform: NodeJS.Platform): readonly string[] {
  if (platform === 'darwin') return ['/usr/lib/libicucore.A.dylib'];
  if (platform === 'win32') return ['icu.dll'];
  const linux = ['libicui18n.so'];
  for (let major = 80; major >= 64; major -= 1) linux.push(`libicui18n.so.${major}`);
  return linux;
}

function platformVersionLibraryCandidates(platform: NodeJS.Platform): readonly string[] {
  if (platform !== 'linux') return [];
  const linux = ['libicuuc.so'];
  for (let major = 80; major >= 64; major -= 1) linux.push(`libicuuc.so.${major}`);
  return linux;
}

function resolveSymbol<Fn>(library: KoffiLibrary, baseName: string, signatureFactory: (symbol: string) => string): Fn | undefined {
  try {
    return library.func(signatureFactory(baseName)) as Fn;
  } catch {
    for (let major = 80; major >= 60; major -= 1) {
      try {
        return library.func(signatureFactory(`${baseName}_${major}`)) as Fn;
      } catch {
        // Try next ICU major version suffix (Linux distros suffix ICU C symbols).
      }
    }
    return undefined;
  }
}

function loadBindingsFromLibrary(koffi: KoffiModule, libraryPath: string): SystemIcuBindings {
  const library = koffi.load(libraryPath);
  const ucolOpen = resolveSymbol<SystemIcuBindings['ucolOpen']>(
    library, 'ucol_open', name => `void* ${name}(const char* loc, _Out_ int32* status)`,
  );
  const ucolClose = resolveSymbol<SystemIcuBindings['ucolClose']>(
    library, 'ucol_close', name => `void ${name}(void* coll)`,
  );
  const ucolGetSortKey = resolveSymbol<SystemIcuBindings['ucolGetSortKey']>(
    library, 'ucol_getSortKey',
    name => `int32 ${name}(void* coll, const uint16* source, int32 sourceLength, _Out_ uint8* result, int32 resultLength)`,
  );
  if (ucolOpen === undefined || ucolClose === undefined || ucolGetSortKey === undefined) {
    throw new Error(`ICU collation symbols unavailable in ${libraryPath}`);
  }
  let uGetVersion = resolveSymbol<(versionOut: Uint8Array) => void>(
    library, 'u_getVersion', name => `void ${name}(_Out_ uint8* versionArray)`,
  );
  if (uGetVersion === undefined) {
    for (const candidate of platformVersionLibraryCandidates(process.platform)) {
      try {
        const ucLib = koffi.load(candidate);
        uGetVersion = resolveSymbol<(versionOut: Uint8Array) => void>(
          ucLib, 'u_getVersion', name => `void ${name}(_Out_ uint8* versionArray)`,
        );
        if (uGetVersion !== undefined) break;
      } catch {
        // Continue probing Linux libicuuc candidates.
      }
    }
  }
  if (uGetVersion === undefined) {
    throw new Error(`ICU u_getVersion symbol unavailable for ${libraryPath}`);
  }
  const versionBytes = new Uint8Array(4);
  uGetVersion(versionBytes);
  if ((versionBytes[0] ?? 0) === 0) {
    throw new Error(`ICU returned invalid version: ${Array.from(versionBytes).join('.')}`);
  }
  const icuVersion = `${versionBytes[0]}.${versionBytes[1]}.${versionBytes[2]}.${versionBytes[3]}`;
  return {icuVersion, ucolOpen, ucolClose, ucolGetSortKey};
}

function loadSystemIcuBindings(libraryPath?: string): SystemIcuBindings {
  const cacheKey = libraryPath ?? `default:${process.platform}`;
  const cached = bindingCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const koffi = require('koffi') as KoffiModule;
  const candidates = libraryPath !== undefined ? [libraryPath] : platformLibraryCandidates(process.platform);
  const errors: unknown[] = [];
  for (const candidate of candidates) {
    try {
      const loaded = loadBindingsFromLibrary(koffi, candidate);
      bindingCache.set(cacheKey, loaded);
      return loaded;
    } catch (cause) {
      errors.push(cause);
    }
  }
  const cause = errors.length === 1 ? errors[0] : new AggregateError(errors, 'Failed to load system ICU library');
  throw new Error(`note_catalog_collation_unavailable：无法加载系统 ICU 排序库（${candidates.join(', ')}）。`, {cause});
}

/** Deterministic collation identity bound to the live system ICU version. */
export function systemIcuCollationVersion(icuVersion: string): string {
  return `system-icu/${icuVersion}/zh-CN/kn-primary/v1`;
}

export interface SystemIcuCollationOptions {
  readonly libraryPath?: string;
}

/**
 * Opens a live system ICU collator configured for `zh-CN-u-kn-true-ks-level1`.
 * The returned collator owns one native `UCollator*` handle; call `close()`
 * after all SQLite callbacks borrowing it have stopped.
 */
export function openSystemIcuCollation(options: SystemIcuCollationOptions = {}): NoteCollation {
  const bindings = loadSystemIcuBindings(options.libraryPath);
  const status = new Int32Array(1);
  const handle = bindings.ucolOpen(LOCALE_ID, status);
  // In ICU4C, UErrorCode <= 0 denotes success or a non-fatal warning (e.g. -128 U_USING_FALLBACK_WARNING).
  if (!handle || (status[0] ?? 1) > 0) {
    if (handle) try {bindings.ucolClose(handle);} catch { /* ignore cleanup error */}
    throw new Error(`note_catalog_collation_unavailable：无法初始化系统 ICU 排序器（status=${status[0]}）。`);
  }
  const collationVersion = systemIcuCollationVersion(bindings.icuVersion);
  let closed = false;
  let u16Buffer = new Uint16Array(128);
  let keyBuffer = new Uint8Array(256);

  return {
    collationVersion,
    sortKey(text: string): Uint8Array {
      if (closed) throw new Error('note_query_runtime_closed');
      if (text.length > u16Buffer.length) u16Buffer = new Uint16Array(text.length);
      for (let index = 0; index < text.length; index += 1) {
        u16Buffer[index] = text.charCodeAt(index);
      }
      let written = bindings.ucolGetSortKey(handle, u16Buffer, text.length, keyBuffer, keyBuffer.length);
      if (written > keyBuffer.length) {
        keyBuffer = new Uint8Array(written);
        written = bindings.ucolGetSortKey(handle, u16Buffer, text.length, keyBuffer, keyBuffer.length);
      }
      if (written <= 0 || written > keyBuffer.length) {
        throw new Error('note_catalog_collation_unavailable：系统 ICU 排序引擎返回无效键。');
      }
      // Strip ICU4C's trailing 0x00 terminator so keys match UCA / binary sort-key encoding.
      const length = keyBuffer[written - 1] === 0 ? written - 1 : written;
      return keyBuffer.slice(0, length);
    },
    close(): void {
      if (closed) return;
      closed = true;
      bindings.ucolClose(handle);
    },
  };
}
