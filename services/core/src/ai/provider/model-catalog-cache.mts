import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { AppHandle } from '../../runtime/app-handle.mts';
import type { ProviderSecret } from '../credential.mts';
import { LlmProviderModelsSerde, type LlmProviderConfig, type LlmProviderModels } from '../model.mts';

export const DEFAULT_PROVIDER_MODEL_CATALOG_TTL_MS = 6 * 60 * 60 * 1000;
const CATALOG_CACHE_DIR_NAME = 'llm-model-catalog';
const CATALOG_SCHEMA_VERSION = 1;
const MAX_CACHE_FILE_BYTES = 8 * 1024 * 1024;

interface PersistedProviderModelCatalog {
  readonly schemaVersion: number;
  readonly providerId: string;
  readonly baseUrl: string;
  readonly protocol: string;
  readonly credentialFingerprint: string;
  readonly fetchedAtMs: number;
  readonly models: LlmProviderModels;
}

const PersistedProviderModelCatalogSerde = defineSerde<PersistedProviderModelCatalog>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u32' } },
    providerId: { shape: { kind: 'string' } },
    baseUrl: { shape: { kind: 'string' } },
    protocol: { shape: { kind: 'string' } },
    credentialFingerprint: { shape: { kind: 'string' } },
    fetchedAtMs: { shape: { kind: 'f64' } },
    models: { shape: { kind: 'ref', resolve: () => LlmProviderModelsSerde.shape } },
  },
});

const knownCacheDirectories = new Set<string>();
const inFlightFetches = new Map<string, { readonly providerId: string; readonly promise: Promise<LlmProviderModels> }>();

export function fingerprintProviderSecret(secret: ProviderSecret): string {
  return createHash('sha256').update(secret.expose(), 'utf8').digest('hex');
}

function sanitizeProviderFileSegment(providerId: string): string {
  return providerId.replace(/[^a-zA-Z0-9._-]/g, '_');
}

export function resolveProviderModelCatalogCacheDir(app: AppHandle): string | null {
  try {
    const cacheDir = app.appCacheDirectory();
    if (!cacheDir) {
      return null;
    }
    knownCacheDirectories.add(cacheDir);
    return cacheDir;
  } catch {
    return null;
  }
}

export function providerModelCatalogCacheFilePath(cacheDir: string, providerId: string): string {
  return path.join(cacheDir, CATALOG_CACHE_DIR_NAME, `${sanitizeProviderFileSegment(providerId)}.json`);
}

async function readFreshCatalogFromDisk(
  cacheDir: string,
  provider: Pick<LlmProviderConfig, 'providerId' | 'baseUrl' | 'protocol'>,
  credentialFingerprint: string,
  ttlMs: number,
  nowMs: number,
): Promise<LlmProviderModels | null> {
  const filename = providerModelCatalogCacheFilePath(cacheDir, provider.providerId);
  let bytes: Buffer;
  try {
    bytes = await readFile(filename);
  } catch {
    return null;
  }
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_CACHE_FILE_BYTES) {
    return null;
  }
  let entry: PersistedProviderModelCatalog;
  try {
    entry = PersistedProviderModelCatalogSerde.decode(bytes);
  } catch {
    return null;
  }
  if (
    entry.schemaVersion !== CATALOG_SCHEMA_VERSION
    || entry.providerId !== provider.providerId
    || entry.baseUrl !== provider.baseUrl
    || entry.protocol !== provider.protocol
    || entry.credentialFingerprint !== credentialFingerprint
  ) {
    return null;
  }
  const ageMs = nowMs - entry.fetchedAtMs;
  if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs >= ttlMs) {
    return null;
  }
  return entry.models;
}

async function writeCatalogAtomically(cacheDir: string, entry: PersistedProviderModelCatalog): Promise<void> {
  const filename = providerModelCatalogCacheFilePath(cacheDir, entry.providerId);
  const directory = path.dirname(filename);
  await mkdir(directory, { recursive: true });
  const tempPath = `${filename}.${randomUUID()}.tmp`;
  const payload = PersistedProviderModelCatalogSerde.encode(entry);
  try {
    await writeFile(tempPath, payload);
    await rename(tempPath, filename);
  } catch (cause) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw cause;
  }
}

export interface FetchProviderModelsWithCacheOptions {
  readonly cacheDir: string | null;
  readonly provider: Pick<LlmProviderConfig, 'providerId' | 'baseUrl' | 'protocol'>;
  readonly credential: ProviderSecret;
  readonly refresh: boolean;
  readonly fetcher: () => Promise<LlmProviderModels>;
  readonly ttlMs?: number;
  readonly now?: () => number;
}

export async function fetchProviderModelsWithCache(
  options: FetchProviderModelsWithCacheOptions,
): Promise<LlmProviderModels> {
  const {
    cacheDir,
    provider,
    credential,
    refresh,
    fetcher,
    ttlMs = DEFAULT_PROVIDER_MODEL_CATALOG_TTL_MS,
    now = () => Date.now(),
  } = options;
  if (cacheDir !== null) {
    knownCacheDirectories.add(cacheDir);
  }
  const credentialFingerprint = fingerprintProviderSecret(credential);
  const flightKey = `${cacheDir ?? ''}::${provider.providerId}::${provider.baseUrl}::${provider.protocol}::${credentialFingerprint}`;
  const existingFlight = inFlightFetches.get(flightKey);
  if (existingFlight !== undefined) {
    return existingFlight.promise;
  }

  const promise = (async () => {
    if (!refresh && cacheDir !== null) {
      const cached = await readFreshCatalogFromDisk(cacheDir, provider, credentialFingerprint, ttlMs, now());
      if (cached !== null) {
        return cached;
      }
    }
    const fetched = await fetcher();
    if (cacheDir !== null) {
      const entry: PersistedProviderModelCatalog = {
        schemaVersion: CATALOG_SCHEMA_VERSION,
        providerId: provider.providerId,
        baseUrl: provider.baseUrl,
        protocol: provider.protocol,
        credentialFingerprint,
        fetchedAtMs: now(),
        models: fetched,
      };
      try {
        await writeCatalogAtomically(cacheDir, entry);
      } catch {
        /* Disk cache persistence is best effort and must not fail model discovery. */
      }
    }
    return fetched;
  })();

  const flightRecord = { providerId: provider.providerId, promise };
  inFlightFetches.set(flightKey, flightRecord);
  try {
    return await promise;
  } finally {
    if (inFlightFetches.get(flightKey) === flightRecord) {
      inFlightFetches.delete(flightKey);
    }
  }
}

export async function invalidateProviderModelCatalogCache(
  providerId: string,
  cacheDir?: string | null,
): Promise<void> {
  for (const [key, entry] of inFlightFetches) {
    if (entry.providerId === providerId) {
      inFlightFetches.delete(key);
    }
  }
  const directories = new Set<string>(knownCacheDirectories);
  if (cacheDir) {
    directories.add(cacheDir);
  }
  await Promise.all(
    [...directories].map(dir =>
      rm(providerModelCatalogCacheFilePath(dir, providerId), { force: true }).catch(() => undefined),
    ),
  );
}
