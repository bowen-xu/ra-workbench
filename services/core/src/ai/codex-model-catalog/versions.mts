// Original core/ai/codex_model_catalog/versions.rs, Workbench c54f796.
import { AiError } from '../error.mts';
import { readBounded, writeJson } from './cache.mts';
import { CLIENT_VERSION } from './index.mts';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { CodexCatalogVersionsSerde as VersionFieldsSerde } from './versions.wire.mts';

export interface CodexCatalogVersions {
  runtimeVersion: string;
  selectedVersion: string;
  availableVersions: string[];
}
export const CodexCatalogVersionsSerde = defineSerde<CodexCatalogVersions>(VersionFieldsSerde.shape);
const RELEASE_URL = 'https://api.github.com/repos/openai/codex/releases/latest';
const MAX_RELEASE_BYTES = 1024 * 1024;
// Original same-module cfg(test) history-bound observation.
export const MAX_VERSIONS = 20;

export function defaultVersions(): CodexCatalogVersions {
  return {
    runtimeVersion: CLIENT_VERSION,
    selectedVersion: CLIENT_VERSION,
    availableVersions: [CLIENT_VERSION],
  };
}

export function versionKey(value: string): readonly [number, number, number] | null {
  const parts = value.split('.');
  if (parts.length !== 3 || parts.some(part => part.length === 0 || part.length > 9 || !/^\d+$/u.test(part) || part.length > 1 && part.startsWith('0'))) {
    return null;
  }
  return parts.map(Number) as [number, number, number];
}

export function isVersion(value: string): boolean {
  return typeof value === 'string' && versionKey(value) !== null;
}

function error(code: string, cause: unknown): AiError {
  return new AiError('CodexVersion', { code, cause: String(cause) });
}

export async function readVersions(path: string): Promise<CodexCatalogVersions> {
  let bytes;
  try {
    bytes = await readBounded(path);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT')
      return defaultVersions();
    throw error('codex_version_settings', cause);
  }
  let value: CodexCatalogVersions;
  try {
    value = JSON.parse(bytes.toString('utf8'));
    if (Object.keys(value).some(key => !['runtimeVersion', 'selectedVersion', 'availableVersions'].includes(key)) || typeof value.runtimeVersion !== 'string' || typeof value.selectedVersion !== 'string' || !Array.isArray(value.availableVersions)) {
      throw 0;
    }
  } catch {
    throw error('codex_version_settings', '版本设置格式无效');
  }
  if (!isVersion(value.selectedVersion) || value.availableVersions.length > MAX_VERSIONS || value.availableVersions.length === 0 || !value.availableVersions.every(isVersion) || !value.availableVersions.includes(value.selectedVersion)) {
    throw error('codex_version_settings', '版本设置内容无效');
  }
  value.runtimeVersion = CLIENT_VERSION;
  merge(value, CLIENT_VERSION);
  return value;
}

export function merge(value: CodexCatalogVersions, latest: string): void {
  const versions = new Set([...value.availableVersions, latest, value.selectedVersion, CLIENT_VERSION]);
  const sorted = [...versions].sort((a, b) => {
    const left = versionKey(a)!, right = versionKey(b)!;
    return right[0] - left[0] || right[1] - left[1] || right[2] - left[2];
  });
  while (sorted.length > MAX_VERSIONS) {
    let index = sorted.length - 1;
    while (index >= 0 && (sorted[index] === value.selectedVersion || sorted[index] === CLIENT_VERSION)) {
      index--;
    }
    sorted.splice(index, 1);
  }
  value.availableVersions = sorted;
  value.runtimeVersion = CLIENT_VERSION;
}

export function decodeRelease(bytes: Buffer): string {
  let value;
  try {
    value = JSON.parse(bytes.toString('utf8'));
    if (typeof value.tag_name !== 'string' || typeof value.draft !== 'boolean' || typeof value.prerelease !== 'boolean') {
      throw 0;
    }
  } catch {
    throw error('codex_version_response', 'GitHub 版本数据格式无效');
  }
  const version = value.tag_name.startsWith('rust-v') ? value.tag_name.slice(6) : '';
  if (value.draft || value.prerelease || !isVersion(version)) {
    throw error('codex_version_response', '未返回有效的 Codex CLI 正式版本');
  }
  return version;
}

import { outboundFetch } from '../provider/system-proxy.mts';

export async function latest(): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    let response;
    try {
      response = await outboundFetch(RELEASE_URL, {
        redirect: 'error',
        headers: { 'User-Agent': 'Research-Assistant', Accept: 'application/vnd.github+json' },
        signal: controller.signal,
      });
    } catch (cause) {
      throw error('codex_version_network', cause);
    }
    if (!response.ok) {
      throw error('codex_version_http', `获取 Codex CLI 版本失败：HTTP ${response.status}`);
    }
    const length = response.headers.get('content-length');
    if (length !== null && Number(length) > MAX_RELEASE_BYTES) {
      throw error('codex_version_response', '版本数据过大');
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response.body!) {
      size += chunk.length;
      if (size > MAX_RELEASE_BYTES) {
        controller.abort();
        throw error('codex_version_response', '版本响应过大');
      }
      chunks.push(Buffer.from(chunk));
    }
    return decodeRelease(Buffer.concat(chunks));
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

export async function writeVersions(path: string, value: CodexCatalogVersions): Promise<void> {
  try {
    await writeJson(path, value);
  } catch (cause) {
    throw error('codex_version_settings', cause);
  }
}
