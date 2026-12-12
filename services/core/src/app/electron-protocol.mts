// Private main/utility-process values. Function owners never cross this port.
export type DesktopPlugin = 'process' | 'dialog' | 'clipboard-manager' | 'opener';
export interface DesktopPaths {
  readonly data: string; readonly configuration: string; readonly cache: string;
  readonly home: string; readonly resources: string; readonly development: string;
}
export interface DesktopInitialization {
  readonly identifier: string; readonly version: string;
  readonly isDebugBuild: boolean; readonly usesDevelopmentData: boolean;
  readonly paths: DesktopPaths;
}
export interface AssetValue {readonly bytes: Uint8Array; readonly mimeType: string; readonly cspHeader: string | null}
export type HostOperation =
  | {readonly name: 'register-plugin'; readonly plugin: DesktopPlugin}
  | {readonly name: 'register-protocol'; readonly scheme: 'ra-workbench-core'}
  | {readonly name: 'install-termination-guard' | 'install-quit-menu' | 'install-updater' | 'window-show' | 'window-focus'}
  | {readonly name: 'application-update-check'; readonly currentVersion: string}
  | {readonly name: 'application-update-download'; readonly token: string}
  | {readonly name: 'application-update-install'; readonly token: string; readonly bytes?: Uint8Array}
  | {readonly name: 'application-update-restart'}
  | {readonly name: 'resolve-asset'; readonly path: string; readonly https: boolean}
  | CommandHostOperation;
export type CommandHostOperation = {readonly name: 'downloads-directory'} | {readonly name: 'reveal-items'; readonly paths: readonly string[]};
export interface PortFailure {readonly code: string; readonly message: string}
export type PortResult = {readonly ok: true; readonly value?: AssetValue | string | null} | {readonly ok: false; readonly error: PortFailure};
export interface ResourceValue {readonly url: string; readonly method: string; readonly headers: readonly (readonly [string, string])[]}
export interface ResourceReply {readonly status: number; readonly headers: readonly (readonly [string, string])[]; readonly bytes: Uint8Array}

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/u.test(value);
}
export function decodeInitialization(value: unknown): DesktopInitialization {
  if (!record(value) || typeof value.identifier !== 'string' || typeof value.version !== 'string'
    || typeof value.isDebugBuild !== 'boolean' || typeof value.usesDevelopmentData !== 'boolean'
    || !record(value.paths)) throw new Error('CORE_INITIALIZATION_INVALID');
  const paths = value.paths;
  for (const key of ['data', 'configuration', 'cache', 'home', 'resources', 'development']) {
    if (typeof paths[key] !== 'string') throw new Error('CORE_INITIALIZATION_INVALID');
  }
  return value as unknown as DesktopInitialization;
}
export function decodeHostOperation(value: unknown): HostOperation {
  if (!record(value)) throw new Error('CORE_HOST_OPERATION_INVALID');
  switch (value.name) {
    case 'register-plugin':
      if (value.plugin === 'process' || value.plugin === 'dialog' || value.plugin === 'clipboard-manager' || value.plugin === 'opener') return {name: value.name, plugin: value.plugin};
      break;
    case 'register-protocol': if (value.scheme === 'ra-workbench-core') return {name: value.name, scheme: value.scheme}; break;
    case 'install-termination-guard': case 'install-quit-menu': case 'install-updater': case 'window-show': case 'window-focus': return {name: value.name};
    case 'application-update-check': if (typeof value.currentVersion === 'string') return {name: value.name, currentVersion: value.currentVersion}; break;
    case 'application-update-download': if (typeof value.token === 'string' && value.token.length > 0) return {name: value.name, token: value.token}; break;
    case 'application-update-install':
      if (typeof value.token === 'string' && value.token.length > 0 && (value.bytes === undefined || value.bytes instanceof Uint8Array)) {
        return value.bytes === undefined ? {name: value.name, token: value.token} : {name: value.name, token: value.token, bytes: value.bytes};
      }
      break;
    case 'application-update-restart': return {name: value.name};
    case 'resolve-asset': if (typeof value.path === 'string' && typeof value.https === 'boolean') return {name: value.name, path: value.path, https: value.https};
      break;
    case 'downloads-directory': return {name: value.name};
    case 'reveal-items': if (Array.isArray(value.paths) && [...value.paths].every(path => typeof path === 'string')) return {name: value.name, paths: [...value.paths] as string[]};
  }
  throw new Error('CORE_HOST_OPERATION_INVALID');
}
export function decodeAsset(value: unknown): AssetValue | null {
  if (value === null) return null;
  if (!record(value) || !(value.bytes instanceof Uint8Array) || typeof value.mimeType !== 'string'
    || value.cspHeader !== null && typeof value.cspHeader !== 'string') throw new Error('CORE_HOST_ASSET_INVALID');
  return {bytes: value.bytes, mimeType: value.mimeType, cspHeader: value.cspHeader};
}
export function decodeFailure(value: unknown): PortFailure {
  if (!record(value) || typeof value.code !== 'string' || typeof value.message !== 'string') throw new Error('CORE_PORT_FAILURE_INVALID');
  return {code: value.code, message: value.message};
}
export function failure(cause: unknown): PortFailure {
  // Original bootstrap adds these two fixed contexts. Preserve the underlying
  // startup diagnostic rather than replacing it with the context alone.
  if (cause instanceof Error && cause.cause !== undefined
    && (cause.message === 'failed to build Research Assistant' || cause.message === 'failed to configure Workbench API test host')) {
    const detail = failure(cause.cause); return {code: detail.code, message: `${cause.message}: ${detail.message}`};
  }
  const code = record(cause) && typeof cause.code === 'string' ? cause.code
    : cause instanceof Error ? /^([A-Z][A-Z0-9_]+)(?::|$)/u.exec(cause.message)?.[1] ?? 'CORE_DESKTOP_OPERATION_FAILED' : 'CORE_DESKTOP_OPERATION_FAILED';
  return {code, message: cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : code};
}
export function headers(value: unknown): readonly (readonly [string, string])[] {
  if (!Array.isArray(value) || !value.every(row => Array.isArray(row) && row.length === 2
    && typeof row[0] === 'string' && typeof row[1] === 'string')) throw new Error('CORE_RESOURCE_HEADERS_INVALID');
  return value as [string, string][];
}
export function headerPairs(value: Headers): [string, string][] {
  const pairs: [string, string][] = []; value.forEach((entry, name) => pairs.push([name, entry])); return pairs;
}
