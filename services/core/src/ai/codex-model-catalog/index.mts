// Original core/ai/codex_model_catalog/mod.rs, Workbench c54f796; Codex e363b08 Apache-2.0 policy.
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChatGptCredentialSource } from '../../agent/authentication/index.mts';
import type { AppHandle } from '../../runtime/app-handle.mts';
import type { LlmCatalogStatus, LlmProviderModels } from '../model.mts';
import { AiError } from '../error.mts';
import { CatalogModel, validate, readOverrides } from './model.mts';
import * as cache from './cache.mts';
import { HttpCatalogTransport, type CatalogTransport } from './transport.mts';
import { readVersions, writeVersions, latest, merge, type CodexCatalogVersions } from './versions.mts';

export type { TruncationPolicy } from './model.mts';
export { sharedTruncationPolicy } from './model.mts';
export { TruncationPolicySerde } from './model.wire.mts';
export type { CodexCatalogVersions };
export { isVersion as validCatalogVersion } from './versions.mts';
export * as commands from './commands.mts';
export const CLIENT_VERSION = '0.146.0';
export const MODELS_URL = 'https://chatgpt.com/backend-api/codex/models';
export const TTL = 300;

export class CatalogSnapshot {
  constructor(readonly models: CatalogModel[], readonly status: LlmCatalogStatus, private readonly accountScopeValue: string | null) { }
  accountScope() {
    return this.accountScopeValue;
  }
  providerModels(): LlmProviderModels {
    return {
      providerId: 'openai',
      models: this.models.filter(value => value.visibility === 'list').map((value, index) => value.descriptor(index === 0)),
      catalog: this.status,
    };
  }
  model(id: string) {
    return this.models.find(value => value.slug === id) ?? null;
  }
}

export async function bundledSnapshot(): Promise<CatalogSnapshot> {
  try {
    const value = JSON.parse(await readFile(new URL('./bundled.json', import.meta.url), 'utf8'));
    const models = value.models.map(CatalogModel.from);
    validate(models);
    return new CatalogSnapshot(models, {
      source: 'bundled',
      stale: true,
      fetchedAt: 0n,
    }, null);
  } catch {
    throw new AiError('Provider', 'invalid_response');
  }
}

export class CodexModelCatalog {
  private refreshTail: Promise<void> = Promise.resolve();
  constructor(private readonly source: ChatGptCredentialSource, readonly directory: string, readonly overrides: string, readonly versionSettings: string, private readonly transport: CatalogTransport = new HttpCatalogTransport()) { }
  static fromApp(app: AppHandle, source: ChatGptCredentialSource): CodexModelCatalog | null {
    try {
      return new CodexModelCatalog(source, join(app.appCacheDirectory(), 'llm-model-metadata/codex-models'), join(app.appConfigDirectory(), 'model-context-overrides.json'), join(app.appConfigDirectory(), 'codex-catalog-versions.json'));
    } catch {
      return null;
    }
  }
  private async locked<T>(operation: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const previous = this.refreshTail;
    this.refreshTail = new Promise(resolve => {
      release = resolve;
    });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }
  async readVersions() {
    return readVersions(this.versionSettings);
  }
  versions(refresh: boolean): Promise<CodexCatalogVersions> {
    return this.locked(async () => {
      const value = await this.readVersions();
      if (refresh) {
        merge(value, await latest());
        await writeVersions(this.versionSettings, value);
      }
      return value;
    });
  }
  selectVersion(version: string): Promise<CodexCatalogVersions> {
    return this.locked(async () => {
      const value = await this.readVersions();
      if (!value.availableVersions.includes(version)) {
        throw new AiError('InvalidInput', '请选择已获取的 Codex CLI 版本');
      }
      value.selectedVersion = version;
      await writeVersions(this.versionSettings, value);
      return value;
    });
  }
  load(force: boolean): Promise<CatalogSnapshot> {
    return this.locked(async () => {
      const version = (await this.readVersions()).selectedVersion;
      let lease;
      try {
        lease = await this.source.acquire();
      } catch {
        throw new AiError('Provider', 'authentication');
      }
      const path = join(this.directory, `${lease.scopeId()}.json`);
      const read = await cache.read(path);
      const previous = read?.client_version === version ? read : null;
      const now = Math.floor(Date.now() / 1000);
      if (now < 0)
        throw new AiError('TemporaryUnavailable');
      const fresh = previous !== null && previous.schema_version === cache.CURRENT_SCHEMA_VERSION && now >= previous.fetched_at && now - previous.fetched_at < TTL;
      let selected: cache.CatalogCache;
      let source: string;
      let stale: boolean;
      if (!force && fresh) {
        selected = previous!;
        source = 'cache';
        stale = false;
      } else {
        try {
          const [models, etag] = await this.transport.fetch(lease, previous?.schema_version === cache.CURRENT_SCHEMA_VERSION ? previous : null, version);
          selected = {
            schema_version: cache.CURRENT_SCHEMA_VERSION,
            client_version: version,
            fetched_at: now,
            etag,
            models,
          };
          try {
            lease.check();
          } catch {
            throw new AiError('Provider', 'authentication');
          }
          await cache.write(path, selected).catch(() => { });
          source = 'remote';
          stale = false;
        } catch (cause) {
          if (cause instanceof AiError && cause.kind === 'Provider' && cause.detail === 'authentication') {
            throw cause;
          }
          if (previous !== null) {
            selected = previous;
            source = 'cache';
            stale = true;
          } else {
            selected = {
              schema_version: cache.CURRENT_SCHEMA_VERSION,
              client_version: version,
              fetched_at: 0,
              etag: null,
              models: (await bundledSnapshot()).models,
            };
            source = 'bundled';
            stale = true;
          }
        }
      }
      try {
        lease.check();
      } catch {
        throw new AiError('Provider', 'authentication');
      }
      const overrides = await readOverrides(this.overrides);
      try {
        lease.check();
      } catch {
        throw new AiError('Provider', 'authentication');
      }
      selected.models = selected.models.map(value => value.withOverride(overrides.get(value.slug))).sort((a, b) => a.priority < b.priority ? -1 : a.priority > b.priority ? 1 : 0);
      return new CatalogSnapshot(selected.models, {
        source,
        stale,
        fetchedAt: BigInt(selected.fetched_at),
      }, lease.scopeId());
    });
  }
  async invalidate(): Promise<void> {
    await this.locked(async () => {
      await rm(this.directory, { recursive: true, force: true }).catch(() => { });
    });
  }
}
