/** Synthetic stores and the real selected package. No user data or provider is opened. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {cp, realpath} from 'node:fs/promises';
import {isAbsolute, join, resolve, sep} from 'node:path';
import type {TestContext} from 'node:test';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {attachPluginData, type RuntimePluginPlatform} from '../../src/app/runtime-plugins.mts';
import {sources} from '../../src/app/core-sources.mts';
import {preparedForPreview, resolverForPreview} from '../../src/ai/agent-configuration/preview.mts';
import {AiCommandError} from '../../src/ai/error.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {fixture, type Fixture} from './plugin-data-fixture.mts';

export const model = Object.freeze({providerId: 'openai', modelId: 'gpt-5.6-terra', revision: 'synthetic-word-transform-v1'});
export const word = Object.freeze({word: '  work  ', before: 'In this ', after: ', we study vision.'});
export const explanation = Object.freeze({translation: '本研究', explanation: '指本文的研究工作。'});
export const capability = 'dictionary.word-explanations';
export const actualPackage = process.env.RA_WORD_PLUGIN_PACKAGE;
export const legacyPackage = process.env.RA_WORD_LEGACY_PLUGIN_PACKAGE;
export const commandCode = (expected: string) => (cause: unknown) => cause instanceof AiCommandError && cause.code() === expected;

export function response(content: string): Response {
  const frames = [{type: 'response.created', response: {id: 'synthetic-response'}},
    {type: 'response.output_item.added', item: {type: 'message', id: 'synthetic-message', role: 'assistant', phase: 'final_answer', content: []}},
    {type: 'response.output_text.delta', item_id: 'synthetic-message', delta: content},
    {type: 'response.output_item.done', item: {type: 'message', id: 'synthetic-message', role: 'assistant', phase: 'final_answer', content: [{type: 'output_text', text: content}]}},
    {type: 'response.completed', response: {id: 'synthetic-response', end_turn: true}}];
  return new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(''), {status: 200, headers: {'content-type': 'text/event-stream'}});
}

export async function startTransforms(t: TestContext, f: Fixture, deadlineMs = 5_000) {
  const projection = await openNoteProjectionRuntime(), catalog = new RuntimePluginCatalog(f.packages);
  const service = new PluginDataService(catalog, {deadlineMs});
  const reports: string[] = [];
  const platform: RuntimePluginPlatform = {protocol: {handle() {}}, resourceDirectory: async () => f.root,
    appDataDirectory: async () => f.data, resolveAsset: async () => null, configuredHeaders: undefined,
    report(message) {reports.push(message);}};
  const selected = await attachPluginData({catalog, pluginData: service, platform}, sources());
  const store = await AppStore.openWithPaths({dataDirectory: f.data, agentConfigurationDirectory: join(f.root, 'configuration')},
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...selected, noteProjectionRuntime: projection}));
  service.attach(store);
  let closed = false;
  const close = async () => {
    if (closed) return; closed = true;
    await service.shutdown(); await store.sharedAgentConnection().close();
    await catalog[Symbol.asyncDispose](); projection.close();
  };
  f.closers.push(close);
  const bodies: JsonValue[] = []; let calls = 0, preparations = 0;
  let reply: (request: Request) => Promise<Response> = async () => response(JSON.stringify(explanation));
  const prepared = await preparedForPreview(model, null, null,
    {vision: false, tools: false, parallelTools: false, reasoningEfforts: []},
    {respond: async request => {calls++; bodies.push(decodeJsonValue(new Uint8Array(await request.clone().arrayBuffer()))); return reply(request);}}, randomUUID());
  const models = resolverForPreview(store, async (host, selection) => {
    preparations++; assert.equal(host, 'Reading'); assert.equal(selection, null); return prepared;
  });
  return {store, catalog, service, selected, reports, close, models, bodies,
    setReply(value: typeof reply) {reply = value;}, calls: () => calls, preparations: () => preparations};
}

export async function actual(t: TestContext, packageInput = actualPackage, legacy = false) {
  assert.ok(packageInput, 'an explicit controlled word package is required'); assert.ok(isAbsolute(packageInput));
  const source = await realpath(packageInput);
  // This explicit gate accepts this repository's controlled temporary build, never a user plugin directory.
  const root = await realpath(resolve('..'));
  assert.ok(legacy
    ? source.startsWith('/private/tmp/ra-doi-package-lzCfdQ/project/artifacts/plugin/')
    : source.startsWith(join(root, 'plugins/ra-literature-library/.tmp') + sep));
  assert.equal(source.split(sep).at(-1), 'package');
  const f = await fixture(t); await cp(source, join(f.packages, 'literature'), {recursive: true, dereference: false});
  const app = await startTransforms(t, f);
  assert.deepEqual(app.reports, []); assert.ok(app.store.modelTransforms());
  const data = app.selected.pluginData?.find(item => item.pluginId === 'literature_library');
  assert.ok(data); assert.equal(data.modelTransforms?.length ?? 0, legacy ? 0 : 2);
  assert.equal(app.store.pluginSchema(data.pluginId)?.kind, 'ready');
  return {...f, ...app, data};
}

export async function until(condition: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!await condition()) {
    if (Date.now() >= deadline) throw new Error('word transform fixture did not reach its explicit barrier');
    await new Promise<void>(resolve => setTimeout(resolve, 10));
  }
}
