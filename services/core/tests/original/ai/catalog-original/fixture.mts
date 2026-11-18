/** Original codex_model_catalog/tests.rs helpers, using the unique synthetic lease. */
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {CodexModelCatalog} from '../../../../src/ai/codex-model-catalog/index.mts';
import {CatalogModel} from '../../../../src/ai/codex-model-catalog/model.mts';
import {CatalogModelSerde} from '../../../../src/ai/codex-model-catalog/model.wire.mts';
import type {CatalogCache} from '../../../../src/ai/codex-model-catalog/cache.mts';
import type {CatalogTransport} from '../../../../src/ai/codex-model-catalog/transport.mts';
import {AiError} from '../../../../src/ai/error.mts';
import type {ChatGptCredentialSource, ChatGptLease} from '../../../../src/agent/authentication/index.mts';
import type {WatchValue} from '../../../../src/runtime/watch-value.mts';
import {syntheticLeaseForAccount} from '../../agent/authentication-contracts-original/fixture.mts';
import {decodeJsonValue, isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

export function models(window: number): CatalogModel[] {
  return [CatalogModel.from({slug: 'gpt-fixture', display_name: 'Fixture', visibility: 'list', priority: 0,
    context_window: window, max_context_window: 1050000, effective_context_window_percent: 95,
    supported_reasoning_levels: [{effort: 'high'}, {effort: 'minimal'}, {effort: 'ultra'}], default_reasoning_level: 'high',
    service_tiers: [{id: 'priority'}]})];
}
export function wire(model: CatalogModel): Record<string, JsonValue> {
  const value = decodeJsonValue(CatalogModelSerde.encode(model)); assert.ok(isJsonObject(value)); return {...value};
}
export function fromWire(values: readonly JsonValue[]): CatalogModel[] {return values.map(value => CatalogModel.from(value));}
export function first<Value>(values: readonly Value[]): Value {const value = values[0]; assert.notEqual(value, undefined); if (value === undefined) assert.fail('original fixture requires a first entry'); return value;}

export class Auth implements ChatGptCredentialSource {
  account = 'account-a';
  readonly epochs: WatchValue<string>[] = [];
  async acquire(): Promise<ChatGptLease> {
    const [lease, epoch] = syntheticLeaseForAccount(this.account); this.epochs.push(epoch); return lease;
  }
}
export type FetchReply = readonly [CatalogModel[], string | null] | AiError;
export class FakeTransport implements CatalogTransport {
  calls = 0;
  readonly replies: FetchReply[] = [];
  readonly etags: Array<string | null> = [];
  readonly versions: string[] = [];
  async fetch(lease: ChatGptLease, previous: CatalogCache | null, version: string): Promise<readonly [CatalogModel[], string | null]> {
    try {lease.check();} catch {throw new AiError('Provider', 'authentication');}
    this.calls++; this.versions.push(version); this.etags.push(previous?.etag ?? null);
    const reply = this.replies.shift(); assert.notEqual(reply, undefined, 'unexpected network fetch');
    if (reply === undefined) assert.fail('unexpected network fetch');
    if (reply instanceof AiError) throw reply;
    return reply;
  }
}
export class RevokingTransport implements CatalogTransport {
  constructor(readonly auth: Auth) {}
  async fetch(): Promise<readonly [CatalogModel[], string | null]> {
    for (const epoch of this.auth.epochs) epoch.sendReplace(randomUUID());
    return [models(500000), null];
  }
}
export async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'codex-catalog-original-'));
  const auth = new Auth(), transport = new FakeTransport();
  const catalog = new CodexModelCatalog(auth, join(directory, 'cache'), join(directory, 'overrides.json'), join(directory, 'versions.json'), transport);
  return {directory, auth, transport, catalog, close: () => rm(directory, {recursive: true, force: true})};
}
