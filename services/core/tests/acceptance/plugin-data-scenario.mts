/** Execute a plugin-owned JSON scenario against Core's public operation wire.
 * The built package and scenario paths are explicitly supplied by the caller. */
import assert from 'node:assert/strict';
import {cp, mkdtemp, readFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import type {PluginTransport, PluginTransportRequest} from '@research-assistant/workbench-sdk/transport';
import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {CommandContext} from '../../src/app/command-context.mts';
import {sources} from '../../src/app/core-sources.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {NodeApplicationHandle} from '../../src/runtime/app-handle.mts';
import {dispatchPluginOperation} from '../../src/runtime-plugins/host-operations/index.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';

type Json = null | boolean | number | string | readonly Json[] | {readonly [key: string]: Json};
type Step = {readonly name: string; readonly reopen?: boolean; readonly capability?: string; readonly operation?: string;
  readonly payload?: Readonly<Record<string, Json>>; readonly requestId?: string; readonly expect?: Json;
  readonly errorCode?: string; readonly capture?: string; readonly equalTo?: string};
type Scenario = {readonly schemaVersion: 1; readonly expectedMigration: number; readonly steps: readonly Step[]};
const builtPackage = process.env.RA_PLUGIN_PACKAGE, scenarioPath = process.env.RA_PLUGIN_SCENARIO;
if (!builtPackage || !path.isAbsolute(builtPackage) || !scenarioPath || !path.isAbsolute(scenarioPath))
  throw new Error('Set RA_PLUGIN_PACKAGE and RA_PLUGIN_SCENARIO to absolute paths');
const scenario = JSON.parse(await readFile(scenarioPath, 'utf8')) as Scenario;
if (scenario.schemaVersion !== 1 || !Number.isInteger(scenario.expectedMigration) || !Array.isArray(scenario.steps))
  throw new Error('Invalid plugin data scenario');
const root = await mkdtemp(path.join(tmpdir(), 'ra-plugin-data-scenario-'));
try {
const packages = path.join(root, 'packages');
await cp(builtPackage, path.join(packages, 'package'), {recursive: true});
const catalog = new RuntimePluginCatalog(packages);
const listing = await catalog.discover();
assert.equal(listing.packages.length, 1, 'exactly one built package is discovered');
const selected = listing.packages[0]!;
assert.ok(isJsonObject(selected.manifest) && typeof selected.manifest.id === 'string', 'package has an identity');
const pluginId = selected.manifest.id;
let service = new PluginDataService(catalog);
const declaration = await service.declaration(selected.packageKey);
assert.ok(declaration, 'built package declares its data');
const runtime = await openNoteProjectionRuntime();
let store = await AppStore.openWithPaths({dataDirectory: path.join(root, 'data'), agentConfigurationDirectory: path.join(root, 'configuration')},
  AppStorePorts.withEvents(new RuntimeEvents(() => undefined), {...sources(), noteProjectionRuntime: runtime, pluginData: [declaration]}));
service.attach(store);
const newApplication = () => new NodeApplicationHandle({identifier: 'com.bowenxu.research-assistant', version: '0.8.0', isDebugBuild: true, usesDevelopmentData: true,
  paths: {data: path.join(root, 'data'), configuration: path.join(root, 'configuration'), cache: path.join(root, 'cache'), home: root, resources: root, development: root}, runtimeEvents: new RuntimeEvents(() => undefined)});
let application = newApplication();
application.manage('RuntimePluginCatalog', catalog); application.manage('PluginDataService', service);
const unavailable = (): never => {throw new Error('UNEXPECTED_PHYSICAL_PORT');};
let context = {application, webview: {resources: {entries: () => new Map().entries(), add: unavailable, get: unavailable, take: unavailable}, windowResources: {entries: () => new Map().entries(), add: unavailable, get: unavailable, take: unavailable}} as unknown as CommandContext['webview'], attachments: {revealItemsInDirectory: unavailable}, updates: {check: unavailable, emit: unavailable, restart: unavailable}, dictionary: {get: unavailable}, download: {downloadDirectory: unavailable}, noteExport: {assetResolver: unavailable}, compile: {agentCompileSynctex: unavailable}, confirmQuit: unavailable};
const transport: PluginTransport = {
  packageKey: selected.packageKey,
  async request<T>({capability, operation, payload, requestId}: PluginTransportRequest): Promise<T> {
    const wire = {packageKey: selected!.packageKey, capability, operation, payload: payload ?? {}, ...(requestId === undefined ? {} : {requestId})};
    const reply = await dispatchPluginOperation(context, `test-${operation}`, Buffer.from(JSON.stringify(wire)));
    if (!reply.ok) {
      if (reply.error.kind === 'declared') throw Object.assign(new Error('operation rejected'), JSON.parse(Buffer.from(reply.error.bytes).toString()));
      throw new Error(`runtime failure: ${JSON.stringify(reply.error)}`);
    }
    assert.equal(reply.result.kind, 'json');
    return JSON.parse(Buffer.from(reply.result.bytes).toString()) as T;
  },
  prepareSettlement: () => {throw new Error('UNEXPECTED_SETTLEMENT');}, isActive: () => true, onClose: () => () => undefined,
};
/** Object expectations are subsets; arrays require the exact length and order. */
function assertSubset(actual: unknown, expected: Json, location: string): void {
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual), `${location}: expected array`);
    assert.equal(actual.length, expected.length, `${location}: array length`);
    expected.forEach((value, index) => assertSubset(actual[index], value, `${location}[${index}]`));
  } else if (expected !== null && typeof expected === 'object') {
    assert.ok(actual !== null && typeof actual === 'object' && !Array.isArray(actual), `${location}: expected object`);
    for (const [key, value] of Object.entries(expected)) assertSubset((actual as Record<string, unknown>)[key], value, `${location}.${key}`);
  } else assert.deepEqual(actual, expected, location);
}
const captured = new Map<string, unknown>();
try {
  const checkSchema = (): void => {
    const schema = store.pluginSchema(pluginId);
    assert.ok(schema?.kind === 'ready', 'package schema is ready');
    assert.equal(schema.version, scenario.expectedMigration);
  };
  checkSchema();
  for (const step of scenario.steps) {
    if (step.reopen === true) {
      // Close the physical SQLite owner and package backend before reopening.
      await service.shutdown();
      await store.sharedAgentConnection().close();
      service = new PluginDataService(catalog);
      store = await AppStore.openWithPaths({dataDirectory: path.join(root, 'data'), agentConfigurationDirectory: path.join(root, 'configuration')},
        AppStorePorts.withEvents(new RuntimeEvents(() => undefined), {...sources(), noteProjectionRuntime: runtime, pluginData: [declaration]}));
      service.attach(store);
      application = newApplication();
      application.manage('RuntimePluginCatalog', catalog); application.manage('PluginDataService', service);
      context = {...context, application};
      checkSchema();
      continue;
    }
    if (typeof step.name !== 'string' || typeof step.capability !== 'string' || typeof step.operation !== 'string')
      throw new Error('Invalid scenario operation');
    const request = {capability: step.capability, operation: step.operation, ...(step.payload === undefined ? {} : {payload: step.payload}),
      ...(step.requestId === undefined ? {} : {requestId: step.requestId})};
    if (step.errorCode !== undefined) {
      await assert.rejects(transport.request(request), (error: unknown) => (error as {code?: string}).code === step.errorCode, step.name);
      continue;
    }
    const result: unknown = await transport.request(request);
    if (step.expect !== undefined) assertSubset(result, step.expect, step.name);
    if (step.equalTo !== undefined) {
      assert.ok(captured.has(step.equalTo), `${step.name}: missing capture`);
      assert.deepEqual(result, captured.get(step.equalTo), step.name);
    }
    if (step.capture !== undefined) captured.set(step.capture, result);
  }
  console.log(JSON.stringify({status: 'passed', steps: scenario.steps.length, migration: scenario.expectedMigration}));
} finally {
  await service.shutdown();
  await store.sharedAgentConnection().close();
  await catalog[Symbol.asyncDispose]();
  runtime.close();
}
} finally {
  await rm(root, {recursive: true, force: true});
}
