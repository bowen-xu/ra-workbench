/** Core-private qualification of one independently built combined package. No plugin
 * source or user profile is imported; the package supplies its actual backend. */
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {cp, mkdir, mkdtemp, readFile, realpath, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import type {TestContext} from 'node:test';
import {encodeJsonValue, isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {sources} from '../../src/app/core-sources.mts';
import {readConversationBindingResolutions} from '../../src/agent/conversation-bindings.mts';
import {SessionKindProviders} from '../../src/agent/session-kinds.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import type {PluginData} from '../../src/plugin-data/declaration.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';

export interface Fixture {
  readonly root: string;
  readonly packages: string;
  readonly packageRoot: string;
  readonly closers: (() => Promise<void>)[];
}

/** The caller must select an existing built package explicitly, never a source checkout
 * or a developer's managed plugin directory. Copies belong only to this test's profile. */
export async function fixture(t: TestContext): Promise<Fixture> {
  const configured = process.env.RA_SESSION_COMBINED_PACKAGE;
  assert.ok(configured !== undefined && isAbsolute(configured), 'RA_SESSION_COMBINED_PACKAGE must be an absolute built package directory');
  const packageRoot = await realpath(configured);
  const manifest: unknown = JSON.parse(await readFile(join(packageRoot, 'manifest.json'), 'utf8'));
  assert.ok(isJsonObject(manifest as JsonValue));
  const fields = manifest as Record<string, unknown>;
  assert.equal(fields.formatVersion, 3, 'qualification requires an actual v3 combined package');
  assert.equal(typeof fields.entry, 'string', 'the same package must contain its frontend entry');
  assert.ok(isJsonObject(fields.backend as JsonValue), 'the same package must declare its backend');
  const root = await mkdtemp(join(tmpdir(), 'ra-session-owner-'));
  const result: Fixture = {root, packages: join(root, 'packages'), packageRoot, closers: []};
  t.after(async () => {
    for (const close of result.closers.reverse()) await close();
    await rm(root, {recursive: true, force: true});
  });
  await mkdir(result.packages);
  await cp(packageRoot, join(result.packages, 'owner'), {recursive: true});
  return result;
}

/** All identities and completeness come from this actual catalog selection. The kind
 * runner calls the same data service whose declarations prepare the actual AppStore. */
export async function open(f: Fixture, options: {readonly migrate?: boolean; readonly catalog?: RuntimePluginCatalog} = {}) {
  const catalog = options.catalog ?? new RuntimePluginCatalog(f.packages);
  const service = new PluginDataService(catalog, {
    backendEnvironment: (pluginId, store) => ({RESEARCH_ASSISTANT_PLUGIN_DATA: join(store.pluginWorkspacesDirectory(), pluginId)}),
  });
  const projection = await openNoteProjectionRuntime();
  let store: AppStore | undefined;
  const close = async () => {
    await service.shutdown();
    await store?.sharedAgentConnection().close();
    await catalog[Symbol.asyncDispose]();
    projection.close();
  };
  try {
    const selection = await catalog.discoverSelection();
    const data: PluginData[] = [];
    for (const selected of selection.listing.packages) {
      const declaration = await service.declaration(selected.packageKey);
      assert.ok(declaration !== undefined, 'every selected qualification package must have actual plugin data');
      assert.equal(declaration.packageKey, selected.packageKey);
      data.push(declaration);
    }
    const kinds = SessionKindProviders.new(data, call => service.run(call));
    const ids = data.map(item => item.pluginId);
    const duplicateIds = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
    store = await AppStore.openWithPaths(
      {dataDirectory: join(f.root, 'data'), agentConfigurationDirectory: join(f.root, 'configuration')},
      AppStorePorts.withEvents(new RuntimeEvents(() => {}), {
        ...sources(), noteProjectionRuntime: projection,
        pluginData: options.migrate === false ? [] : data,
        pluginDataSelectionComplete: selection.complete,
        pluginDataSelectionConflicts: duplicateIds,
        ...(kinds.providers === null ? {} : {sessionKinds: kinds.providers}),
        sessionKindInventory: {complete: selection.complete, conflicts: kinds.conflicts},
      }),
    );
    service.attach(store);
    f.closers.push(close);
    return {catalog, service, store, selection, data, kinds};
  } catch (cause) {await close(); throw cause;}
}

/** Core-owned synthetic SQL, deliberately without model configuration or manuscript
 * files. The package's real scope operation reads this actual active manuscript. */
export async function seed(store: AppStore, kind: string): Promise<{resourceId: string; conversationId: string}> {
  const resourceId = randomUUID(), conversationId = randomUUID(), projectId = randomUUID();
  const guard = await store.connection();
  try {
    await guard.raw.run('insert into research_projects(id,title,summary,created_at) values(?1,?2,?3,?4)',
      [projectId, 'Synthetic qualification', 'No research content', '2026-12-08T00:00:00Z']);
    await guard.raw.run('insert into manuscripts(id,project_id,title,root_path,status,created_at,updated_at) values(?1,?2,?3,?4,?5,?6,?6)',
      [resourceId, projectId, 'Synthetic owner qualification', 'main.tex', 'active', '2026-12-08T00:00:00Z']);
    await guard.raw.run('insert into agent_conversations(id,title) values(?1,?2)', [conversationId, 'Synthetic qualification']);
    await guard.raw.run('insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,?2,?3)',
      [conversationId, kind, resourceId]);
  } finally {await guard.close();}
  return {resourceId, conversationId};
}

export async function resolution(store: AppStore, conversationId: string): Promise<JsonValue> {
  const result = await readConversationBindingResolutions(store, conversationId);
  assert.ok(isJsonObject(result) && Array.isArray(result.bindings));
  assert.equal(result.bindings.length, 1);
  const binding = result.bindings[0];
  assert.ok(binding !== undefined && isJsonObject(binding));
  return binding;
}

export function soleKind(data: readonly PluginData[]) {
  assert.equal(data.length, 1, 'qualification must select exactly the supplied package');
  const owner = data[0];
  assert.ok(owner !== undefined);
  const declaration = owner.submissionKinds.find(item => item.kind === 'manuscript')
    ?? (owner.submissionKinds.length === 1 ? owner.submissionKinds[0] : undefined);
  assert.ok(declaration !== undefined, 'the actual package must provide manuscript or one unique session kind');
  return {owner, kind: declaration.kind};
}

/** Plain report wire for the Web consumer, retaining the actual discovered manifest. */
export function wire(value: unknown): unknown {
  return JSON.parse(Buffer.from(encodeJsonValue(value as JsonValue)).toString('utf8')) as unknown;
}
export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
