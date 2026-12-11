import {randomUUID} from 'node:crypto';
import {open, rename, unlink, type FileHandle} from 'node:fs/promises';
import {join, sep} from 'node:path';
import {decodeJsonValue, encodeJsonValue, isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Discovered, PackageSnapshot, RuntimePluginPackage} from '../index.mts';
import * as files from '../files.mts';
import {computePackageKey} from '../scan.mts';
import * as store from './store.mts';

const STARTUP_INDEX_FILE = 'startup-index.json';
const MAX_STARTUP_INDEX_BYTES = 16 * 1024 * 1024;
const DIGEST_PATTERN = /^[a-f0-9]{64}$/u;

/**
 * Reads and cryptographically validates `<managedRoot>/startup-index.json`
 * against the active `registry.json` revision and each package's Merkle
 * `packageKey`. Any mismatch returns `undefined` so the caller safely falls
 * back to full directory scanning. Every actual file read via
 * `catalog.resource()` still verifies realpath and SHA-256 in real time.
 */
export async function loadStartupIndex(
  managedRoot: string,
  expectedRegistryRevision: string,
  expectedPackagesRoot: string,
): Promise<ReadonlyMap<string, {readonly id: string; readonly discovered: Discovered[number]}> | undefined> {
  let bytes: Uint8Array;
  try {
    const [, raw] = await files.read(managedRoot, managedRoot, STARTUP_INDEX_FILE);
    bytes = raw;
  } catch {
    return undefined;
  }
  if (bytes.length === 0 || bytes.length > MAX_STARTUP_INDEX_BYTES) return undefined;
  let parsed: JsonValue;
  try {parsed = decodeJsonValue(bytes);} catch {return undefined;}
  if (!isJsonObject(parsed)) return undefined;
  if (parsed.formatVersion !== 1n
    || parsed.registryRevision !== expectedRegistryRevision
    || parsed.packagesRoot !== expectedPackagesRoot
    || !isJsonObject(parsed.packages)) {
    return undefined;
  }
  const result = new Map<string, {readonly id: string; readonly discovered: Discovered[number]}>();
  for (const [key, entry] of Object.entries(parsed.packages)) {
    if (!store.validKey(key) || !isJsonObject(entry)) return undefined;
    const id = entry.id;
    const realDirectory = entry.realDirectory;
    const manifest = entry.manifest;
    const rawFiles = entry.files;
    if (typeof id !== 'string' || !store.validId(id)
      || typeof realDirectory !== 'string'
      || !isJsonObject(manifest) || manifest.id !== id
      || !isJsonObject(rawFiles)) {
      return undefined;
    }
    const directory = join(expectedPackagesRoot, key);
    if (realDirectory !== directory && !realDirectory.startsWith(expectedPackagesRoot + sep)) return undefined;
    const fileMap = new Map<string, {realPath: string; sha256: string}>();
    for (const [relativePath, descriptor] of Object.entries(rawFiles)) {
      try {files.relativePath(relativePath);} catch {return undefined;}
      if (!isJsonObject(descriptor)) return undefined;
      const realPath = descriptor.realPath, sha256 = descriptor.sha256;
      if (typeof realPath !== 'string' || !realPath.startsWith(realDirectory + sep)
        || typeof sha256 !== 'string' || !DIGEST_PATTERN.test(sha256)) {
        return undefined;
      }
      fileMap.set(relativePath, {realPath, sha256});
    }
    if (!fileMap.has('manifest.json')) return undefined;
    // Recompute the Merkle packageKey from the indexed file digests so any
    // tampering with startup-index.json cannot substitute a fake file hash.
    if (computePackageKey(fileMap) !== key) return undefined;
    const pkg: RuntimePluginPackage = {packageKey: key, manifest};
    const snapshot: PackageSnapshot = {
      configuredRoot: expectedPackagesRoot,
      controlledRoot: expectedPackagesRoot,
      directory,
      realDirectory,
      files: fileMap,
    };
    result.set(key, {id, discovered: [pkg, snapshot]});
  }
  return result;
}

/**
 * Atomically writes `<managedRoot>/startup-index.json` for the verified set of
 * active managed packages. Best-effort: failures never abort plugin startup.
 */
export async function writeStartupIndex(
  managedRoot: string,
  registryRevision: string,
  packagesRoot: string,
  entries: readonly {readonly id: string; readonly discovered: Discovered[number]}[],
): Promise<void> {
  const packages: Record<string, JsonValue> = {};
  for (const {id, discovered: [pkg, snapshot]} of entries) {
    const fileRecord: Record<string, JsonValue> = {};
    for (const [relativePath, descriptor] of snapshot.files) {
      fileRecord[relativePath] = {realPath: descriptor.realPath, sha256: descriptor.sha256};
    }
    packages[pkg.packageKey] = {
      id,
      realDirectory: snapshot.realDirectory,
      manifest: pkg.manifest,
      files: fileRecord,
    };
  }
  const bytes = encodeJsonValue({
    formatVersion: 1n,
    registryRevision,
    packagesRoot,
    packages,
  });
  if (bytes.length > MAX_STARTUP_INDEX_BYTES) return;
  const temporary = join(managedRoot, `.startup-index-${randomUUID()}`);
  let handle: FileHandle | undefined;
  try {
    handle = await open(temporary, 'wx', 0o600);
    await handle.writeFile(bytes);
    await handle.close();
    handle = undefined;
    await rename(temporary, join(managedRoot, STARTUP_INDEX_FILE));
  } catch {
    // Best-effort cache write; full scan remains the authoritative fallback.
  } finally {
    await handle?.close().catch(() => {});
    await unlink(temporary).catch(() => {});
  }
}

/** Removes any stale `startup-index.json` when `registry.json` is mutated. */
export async function invalidateStartupIndex(managedRoot: string): Promise<void> {
  await unlink(join(managedRoot, STARTUP_INDEX_FILE)).catch(() => {});
}
