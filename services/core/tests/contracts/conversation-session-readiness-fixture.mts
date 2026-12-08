/** Actual catalog, data declarations and SQL migration for the readiness query. The
 * package's backend and session runner both fail if this observation invokes them. */
import assert from 'node:assert/strict';
import {access} from 'node:fs/promises';
import {join} from 'node:path';
import {encodeJsonValue, decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {CommandContext} from '../../src/app/command-context.mts';
import {dispatchCoreCommand} from '../../src/app/command-dispatch.mts';
import {sources} from '../../src/app/core-sources.mts';
import {attachPluginData, type RuntimePluginPlatform} from '../../src/app/runtime-plugins.mts';
import {SessionKindProviders} from '../../src/agent/session-kinds.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {writePackage, type Fixture} from './plugin-data-fixture.mts';

export const ID = 'sample-ready', KIND = 'specimen:v2';
export const MIGRATION = 'create table sample_ready__items (id text primary key);';
export const runner = async (): Promise<never> => {throw new Error('READ_MUST_NOT_INVOKE_PLUGIN');};

/** A fixture-owned package Core has never seen, not a supplied readiness/schema map. */
export async function packageWithKind(f: Fixture, options: {readonly id?: string; readonly migrations?: readonly string[]; readonly claimsCore?: boolean} = {}) {
  const id = options.id ?? ID, sentinel = join(f.root, `${id}-backend-started`);
  await writePackage(join(f.packages, id), id, options.migrations ?? [MIGRATION], {
    capability: 'sample.scope', statements: {}, operations: [['confirm_scope', 'read']],
    backend: `#!/usr/bin/env node\nimport {writeFileSync} from 'node:fs';\nwriteFileSync(${JSON.stringify(sentinel)}, 'started');\nthrow new Error('READ_MUST_NOT_START_PLUGIN');\n`,
    agent: {submissionKinds: [KIND, ...(options.claimsCore === true ? ['note'] : [])]
      .map(kind => ({kind, instructions: 'Synthetic readiness fixture.\n\n', check: 'confirm_scope'}))},
  });
  return sentinel;
}

/** Startup composition uses real discovery completeness and actual kind conflicts.
 * Only the runner is replaced with a refusal: this query must never invoke a check. */
export async function open(f: Fixture, options: {readonly prepareSchema?: boolean; readonly catalog?: RuntimePluginCatalog} = {}) {
  const catalog = options.catalog ?? new RuntimePluginCatalog(f.packages), service = new PluginDataService(catalog);
  const projection = await openNoteProjectionRuntime();
  let store: AppStore | undefined;
  const close = async () => {
    await service.shutdown(); await store?.sharedAgentConnection().close();
    await catalog[Symbol.asyncDispose](); projection.close();
  };
  try {
    const selection = await catalog.discoverSelection(), reports: string[] = [];
    const platform = {report(message: string) {reports.push(message);}} as unknown as RuntimePluginPlatform;
    const attached = await attachPluginData({catalog, pluginData: service, platform}, {...sources(), noteProjectionRuntime: projection});
    const data = attached.pluginData ?? [], kinds = SessionKindProviders.new(data, runner);
    assert.deepEqual(attached.sessionKindInventory, {complete: selection.complete, conflicts: kinds.conflicts});
    store = await AppStore.openWithPaths({dataDirectory: f.data, agentConfigurationDirectory: join(f.root, 'configuration')},
      AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...attached,
        pluginData: options.prepareSchema === false ? [] : data,
        ...(kinds.providers === null ? {} : {sessionKinds: kinds.providers}),
      }));
    service.attach(store);
    f.closers.push(close);
    return {store, data, selection, reports};
  } catch (cause) {await close(); throw cause;}
}

export function context(store: AppStore): CommandContext {
  return {application: {state(name: string) {assert.equal(name, 'AppStore'); return store;}}} as unknown as CommandContext;
}
export function dispatch(store: AppStore, command: string, input: unknown) {
  return dispatchCoreCommand(context(store), 'readiness-query', command, Buffer.from(JSON.stringify(input)));
}
export async function bytes(store: AppStore, command: string, conversationId: string): Promise<Uint8Array> {
  const reply = await dispatch(store, command, {conversationId});
  assert.equal(reply.ok, true);
  if (!reply.ok) throw new Error('expected successful Core query');
  assert.equal(reply.result.kind, 'json');
  return reply.result.bytes;
}
export async function value(store: AppStore, command: string, conversationId: string): Promise<JsonValue> {
  return decodeJsonValue(await bytes(store, command, conversationId));
}
export async function insert(store: AppStore, conversationId: string, bindings: readonly {kind: string; resourceId: string}[]): Promise<void> {
  const guard = await store.connection();
  try {
    await guard.raw.run('insert into agent_conversations(id,title) values(?1,?2)', [conversationId, 'Synthetic readiness']);
    for (const binding of bindings) await guard.raw.run(
      'insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,?2,?3)',
      [conversationId, binding.kind, binding.resourceId]);
  } finally {await guard.close();}
}
export async function noBackend(sentinel: string): Promise<void> {
  await assert.rejects(access(sentinel), cause => cause instanceof Error && 'code' in cause && cause.code === 'ENOENT');
}
export const encoded = (value: JsonValue): Uint8Array => encodeJsonValue(value);
