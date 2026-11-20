import path from 'node:path';

/** App-owned physical selection. Renderer and plugin inputs never choose an
 * FFI library. The macOS system ABI is delivered by the OS (also via dyld's
 * shared cache); it must not be copied or inferred from a filesystem scan. */
export function sqliteLibraryResource(platform: NodeJS.Platform, override: string | undefined): string {
  if (override !== undefined) {
    const paths = platform === 'win32' ? path.win32 : path.posix;
    if (!paths.isAbsolute(override) || override.includes('\0')) throw Object.assign(new Error('SQLITE_LIBRARY_RESOURCE_INVALID'), {code: 'SQLITE_LIBRARY_RESOURCE_INVALID'});
    return override;
  }
  if (platform === 'darwin') return '/usr/lib/libsqlite3.dylib';
  throw Object.assign(new Error(`SQLITE_LIBRARY_RESOURCE_REQUIRED: no validated default resource for ${platform}`), {code: 'SQLITE_LIBRARY_RESOURCE_REQUIRED'});
}
