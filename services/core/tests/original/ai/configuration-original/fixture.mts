/** Original agent_configuration/tests.rs fixture, routes and credential sources. */
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {extname, join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {openFixtureConnection} from '../../agent/sqlite-fixture-owner.mts';
import {AgentModelResolver, AgentModelPreparationError} from '../../../../src/ai/agent-configuration.mts';
import type {AgentModelSelection} from '../../../../src/ai/agent-configuration.mts';
import {JsonCredentialStore} from '../../../../src/ai/credential.mts';
import {AuthenticationError} from '../../../../src/agent/authentication/index.mts';
import type {ChatGptCredentialSource, ChatGptLease} from '../../../../src/agent/authentication/index.mts';
import type {WatchValue} from '../../../../src/runtime/watch-value.mts';
import {Database} from '../../../../src/data-interface/database.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import {AppStore} from '../../../../src/storage/app-store.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {CodexModelCatalog, bundledSnapshot} from '../../../../src/ai/codex-model-catalog/index.mts';
import type {CatalogTransport} from '../../../../src/ai/codex-model-catalog/transport.mts';
import {migrateThrough} from '../../../../../../tests/integration/data-migration-original-fixture.mts';
import {syntheticLeaseForAccount} from '../../agent/authentication-contracts-original/fixture.mts';
import {SubmissionInputSerde} from '@research-assistant/agent-core/submission';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {ModelIdentity} from '@research-assistant/agent-core/protocol';
import {FrozenContextPolicySerde} from '../../../../src/agent/repository/context-policy.mts';

export async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'agent-model-configuration-original-'));
  const credentials = JsonCredentialStore.fromPath(join(directory, 'fixture-credentials.json'));
  await credentials.set('deepseek', 'synthetic-deepseek'); await credentials.set('qwen', 'synthetic-qwen');
  const db = await openFixtureConnection(); await migrateThrough(db, 67);
  for (const provider of ['deepseek', 'qwen', 'openai']) await db.run("insert into llm_provider_configs (provider_id,enabled,base_url,timeout_ms,updated_at) values (?1,1,'',60000,'fixture') on conflict(provider_id) do update set enabled=1,base_url=''", [provider]);
  const resolver = new AgentModelResolver(Database.forCompatibilityFixture(db), credentials);
  // Original Rust cfg(test) resolves absent catalogs from the bundled snapshot.
  // Keep that fallback in this explicit fixture, outside production preparation.
  resolver.codexCatalog = new BundledTestCatalog(new UnavailableChatGpt(), join(directory, 'bundled-cache'), join(directory, 'overrides.json'), join(directory, 'versions.json'), new NoNetwork());
  const result = {resolver, directory, db, close: async () => {if (db.open) await db.close(); await rm(directory, {recursive: true, force: true});}};
  await route(result, 'default', 'text', 'deepseek', 'global-model'); return result;
}
export async function route(fixture: {db: Connection}, kind: string, id: string, provider: string, model: string): Promise<void> {
  await fixture.db.run("insert into llm_model_routes (route_kind,route_id,model_kind,provider_id,model_id,updated_at) values (?1,?2,'text',?3,?4,'fixture') on conflict(route_kind,route_id) do update set provider_id=excluded.provider_id,model_id=excluded.model_id", [kind, id, provider, model]);
}
export function selection(providerId: string, modelId: string): AgentModelSelection {return {providerId, modelId, reasoningEffort: null, serviceTier: null};}
export class UnavailableChatGpt implements ChatGptCredentialSource {
  calls = 0;
  async acquire(): Promise<ChatGptLease> {this.calls++; throw new AuthenticationError('Unavailable');}
}
export class CatalogAuth implements ChatGptCredentialSource {
  readonly senders: WatchValue<string>[] = [];
  async acquire(): Promise<ChatGptLease> {const [lease, sender] = syntheticLeaseForAccount('catalog-preparation-fixture'); this.senders.push(sender); return lease;}
}
/** Exact original cfg(test) NoNetwork + cached_fixture helper, relocated into
 * the test owner rather than adding a parallel catalog or a real fetch. */
class NoNetwork implements CatalogTransport {
  async fetch(): Promise<never> {assert.fail('cached fixture must not contact the provider');}
}
class BundledTestCatalog extends CodexModelCatalog {
  override load() {return bundledSnapshot();}
}
export function cachedCatalog(source: ChatGptCredentialSource, directory: string, overrides: string): CodexModelCatalog {
  const extension = extname(directory), versionSettings = directory.slice(0, directory.length - extension.length) + '.versions.json';
  return new CodexModelCatalog(source, directory, overrides, versionSettings, new NoNetwork());
}
export function preparationError(kind: AgentModelPreparationError['kind']) {
  return (error: unknown): boolean => error instanceof AgentModelPreparationError && error.kind === kind;
}
export function submission(model: ModelIdentity, reasoningEffort: string | null, serviceTier: string | null, text: string): SubmissionRecord {
  return {conversation_id: randomUUID(), request_id: randomUUID(), turn_id: randomUUID(), context_snapshot_id: randomUUID(),
    input: {remoteCompactionV2: null, model: structuredClone(model), reasoningEffort, serviceTier, text,
      context: [], userInput: [], skillInstructions: [], instructions: [], instructionConfigs: [], skills: []}};
}
export async function storeFixture(directory: string) {
  const db = await openFixtureConnection(); await migrate(db);
  const store = await AppStore.forTest(db, join(directory, 'objects')); return {db, store};
}
export async function persistSubmission(store: AppStore, record: SubmissionRecord, title: 'catalog fixture' | 'reset fixture'): Promise<void> {
  const db = await store.sharedAgentConnection().lock();
  try {
    await db.raw.run(title === 'catalog fixture' ? "insert into agent_conversations(id,title) values(?1,'catalog fixture')" : "insert into agent_conversations(id,title) values(?1,'reset fixture')", [record.conversation_id]);
    await db.raw.run('insert into agent_submissions(conversation_id,request_id,turn_id,context_snapshot_id,schema_version,input_json) values(?1,?2,?3,?4,1,?5)', [record.conversation_id, record.request_id, record.turn_id, record.context_snapshot_id, new TextDecoder().decode(SubmissionInputSerde.encode(record.input))]);
  } finally {await db.close();}
}
export async function savedPolicy(store: AppStore, turn: string) {
  const db = await store.sharedAgentConnection().lock();
  try {
    const row = await db.raw.get('select policy_json from agent_context_policies where turn_id=?1', [turn]);
    assert.ok(row && typeof row.policy_json === 'string');
    return {encoded: row.policy_json, policy: FrozenContextPolicySerde.decode(Buffer.from(row.policy_json))};
  } finally {await db.close();}
}
