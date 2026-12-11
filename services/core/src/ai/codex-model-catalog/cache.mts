// Original core/ai/codex_model_catalog/cache.rs, Workbench c54f796.
import { open, mkdir, writeFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { CatalogModel, validate } from './model.mts';
import { isVersion } from './versions.mts';

export const CURRENT_SCHEMA_VERSION = 2, MAX_BYTES = 8 * 1024 * 1024;

export interface CatalogCache {
  schema_version: number;
  client_version: string;
  fetched_at: number;
  etag: string | null;
  models: CatalogModel[];
}

export async function readBounded(path: string): Promise<Buffer> {
  await using file = await open(path, 'r');
  const bytes = Buffer.alloc(MAX_BYTES + 1);
  let total = 0;
  while (total < bytes.length) {
    const { bytesRead } = await file.read(bytes, total, bytes.length - total, null);
    if (bytesRead === 0)
      break;
    total += bytesRead;
  }
  if (total > MAX_BYTES) {
    throw Object.assign(new Error('catalog too large'), { code: 'EINVAL' });
  }
  return bytes.subarray(0, total);
}

export async function read(path: string): Promise<CatalogCache | null> {
  try {
    const raw = JSON.parse((await readBounded(path)).toString('utf8'));
    if (Object.keys(raw).some(key => !['schema_version', 'client_version', 'fetched_at', 'etag', 'models'].includes(key))) {
      return null;
    }
    const cache: CatalogCache = { ...raw, models: raw.models.map(CatalogModel.from) };
    if (![1, CURRENT_SCHEMA_VERSION].includes(cache.schema_version) || !isVersion(cache.client_version) || !Number.isSafeInteger(cache.fetched_at) || cache.fetched_at < 0 || cache.etag !== null && (Buffer.byteLength(cache.etag) > 1024 || /[\r\n\u0000]/u.test(cache.etag))) {
      return null;
    }
    validate(cache.models);
    return cache;
  } catch {
    return null;
  }
}
export const write = writeJson;

export async function writeJson(path: string, value: unknown): Promise<void> {
  const parent = dirname(path);
  await mkdir(parent, { recursive: true });
  const temporary = join(parent, `.${randomUUID()}.tmp`);
  await writeFile(temporary, JSON.stringify(value));
  try {
    await rename(temporary, path);
  } catch (cause) {
    await rm(temporary, { force: true }).catch(() => { });
    throw cause;
  }
}
