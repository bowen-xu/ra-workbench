/** Execute a plugin-owned JSON scenario against Core's public operation wire.
 * The built package and scenario paths are explicitly supplied by the caller. */
import assert from 'node:assert/strict';
import {cp, lstat, mkdir, mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createServer, type Server} from 'node:http';
import {randomUUID} from 'node:crypto';
import type {PluginTransport, PluginTransportRequest} from '@research-assistant/workbench-sdk/transport';
import {decodeJsonValue, encodeJsonValue, isJsonObject, type JsonValue as ExactJson} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {CommandContext} from '../../src/app/command-context.mts';
import {sources} from '../../src/app/core-sources.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {dispatchCoreCommand} from '../../src/app/command-dispatch.mts';
import {executeCoreCommand} from '../../src/app/command-execution.mts';
import {UnknownCommandError} from '../../src/app/command-arguments.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {NodeApplicationHandle} from '../../src/runtime/app-handle.mts';
import {dispatchPluginOperation} from '../../src/runtime-plugins/host-operations/index.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {assertLegacyHistory, createLegacyScenario, validateLegacyScenario, type LegacyScenario} from './plugin-data-scenario-legacy.mts';
import {exactScenarioValue as exact} from './plugin-data-scenario-exact.mts';

type Json = null | boolean | number | string | readonly Json[] | {readonly [key: string]: Json};
type FileExpectation = {readonly name: string; readonly contains?: readonly string[]; readonly excludes?: readonly string[];
  readonly json?: Json; readonly arrayLengths?: Readonly<Record<string, number>>};
type FixtureCell = {readonly table: string; readonly keyColumn: string; readonly key: string | number;
  readonly column: string; readonly value: string | number | null | {readonly bytes: readonly number[]}};
type Step = {readonly name: string; readonly reopen?: boolean; readonly capability?: string; readonly operation?: string;
  readonly payload?: Readonly<Record<string, Json>>; readonly requestId?: string; readonly expect?: Json;
  readonly valueFormat?: 'exact-json'; readonly errorExpect?: Json;
  readonly errorCode?: string; readonly capture?: string; readonly equalTo?: string;
  readonly retiredCommand?: string;
  readonly fixtureWrite?: FixtureCell; readonly fixtureExpect?: FixtureCell;
  readonly fixtureReject?: {readonly cell: FixtureCell; readonly message: string};
  readonly background?: {readonly kind: 'start' | 'wait'; readonly name: string; readonly ticket?: string};
  readonly inspectOutput?: {readonly capture: string; readonly directoryField: string; readonly files: readonly FileExpectation[]}};
type Scenario = {readonly schemaVersion: 1; readonly expectedMigration: number; readonly legacy?: LegacyScenario; readonly steps: readonly Step[];
  readonly http?: {readonly expectedRequests: number; readonly routes: readonly {readonly path: string; readonly status: number; readonly contentType?: string; readonly body?: string}[]}};
const builtPackage = process.env.RA_PLUGIN_PACKAGE, scenarioPath = process.env.RA_PLUGIN_SCENARIO;
if (!builtPackage || !path.isAbsolute(builtPackage) || !scenarioPath || !path.isAbsolute(scenarioPath))
  throw new Error('Set RA_PLUGIN_PACKAGE and RA_PLUGIN_SCENARIO to absolute paths');
const scenario = JSON.parse(await readFile(scenarioPath, 'utf8')) as Scenario;
if (scenario.schemaVersion !== 1 || !Number.isInteger(scenario.expectedMigration) || !Array.isArray(scenario.steps))
  throw new Error('Invalid plugin data scenario');
/** Only scenario payload placeholders may name paths outside their content.
 * This harness runs trusted plugin packages; it is not a plugin sandbox. */
function validatePayload(value: Json): void {
  if (typeof value === 'string') {
    if (value === '$OUTPUT' || value === '$MISSING_OUTPUT') return;
    if (path.posix.isAbsolute(value) || path.win32.isAbsolute(value) || /^[A-Za-z]:/u.test(value)
      || /^~(?:[\\/]|$)/u.test(value) || value.split(/[\\/]/u).includes('..') || value.includes('\0')) {
      throw new Error('Plugin scenario payload must use a temporary path placeholder');
    }
  } else if (Array.isArray(value)) {
    for (const item of value) validatePayload(item);
  } else if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) validatePayload(item);
  }
}
for (const step of scenario.steps) if (step.payload !== undefined) validatePayload(step.payload);
const root = await mkdtemp(path.join(tmpdir(), 'ra-plugin-data-scenario-'));
let server: Server | undefined, httpBase: string | undefined, httpRequests = 0, unexpectedHttp = false;
try {
if (scenario.http !== undefined) {
  const {routes, expectedRequests} = scenario.http;
  if (!Array.isArray(routes) || routes.length > 32 || !Number.isSafeInteger(expectedRequests) || expectedRequests < 0 || expectedRequests > 100
    || routes.some(route => typeof route.path !== 'string' || !route.path.startsWith('/') || route.path.includes('..')
      || /[?#\u0000-\u001f\u007f]/u.test(route.path) || !Number.isInteger(route.status) || route.status < 200 || route.status > 599
      || (route.contentType !== undefined && (typeof route.contentType !== 'string' || /[\r\n]/u.test(route.contentType)))
      || (route.body !== undefined && (typeof route.body !== 'string' || Buffer.byteLength(route.body) > 1024 * 1024)))
    || new Set(routes.map(route => route.path)).size !== routes.length) throw new Error('Invalid synthetic HTTP scenario');
  server = createServer((request, response) => {
    const route = request.method === 'GET' ? routes.find(item => item.path === request.url) : undefined;
    httpRequests++;
    if (route === undefined) {unexpectedHttp = true; response.writeHead(404).end(); return;}
    response.statusCode = route.status;
    if (route.contentType !== undefined) response.setHeader('content-type', route.contentType);
    response.end(route.body ?? '');
  });
  await new Promise<void>((resolve, reject) => {server!.once('error', reject); server!.listen(0, '127.0.0.1', resolve);});
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Synthetic HTTP server failed to bind');
  httpBase = `http://127.0.0.1:${address.port}`;
}
const outputDirectory = path.join(root, 'output');
await mkdir(outputDirectory);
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
if (declaration === undefined) throw new Error('built package must declare its data');
const adoptedTables = declaration.adopts;
if (scenario.legacy !== undefined) validateLegacyScenario(scenario.legacy, adoptedTables);
const runtime = await openNoteProjectionRuntime();
let legacyHistory;
try {legacyHistory = scenario.legacy === undefined ? undefined : await createLegacyScenario(path.join(root, 'data'), scenario.legacy, adoptedTables, runtime);}
catch (cause) {runtime.close(); await catalog[Symbol.asyncDispose](); throw cause;}
let store = await AppStore.openWithPaths({dataDirectory: path.join(root, 'data'), agentConfigurationDirectory: path.join(root, 'configuration')},
  AppStorePorts.withEvents(new RuntimeEvents(() => undefined), {...sources(), noteProjectionRuntime: runtime, pluginData: [declaration]}));
service.attach(store);
const newApplication = () => new NodeApplicationHandle({identifier: 'com.bowenxu.research-assistant', version: '0.8.0', isDebugBuild: true, usesDevelopmentData: true,
  paths: {data: path.join(root, 'data'), configuration: path.join(root, 'configuration'), cache: path.join(root, 'cache'), home: root, resources: root, development: root}, runtimeEvents: new RuntimeEvents(() => undefined)});
let application = newApplication();
application.manage('RuntimePluginCatalog', catalog); application.manage('PluginDataService', service);
const unavailable = (): never => {throw new Error('UNEXPECTED_PHYSICAL_PORT');};
let context = {application, webview: {resources: {entries: () => new Map().entries(), add: unavailable, get: unavailable, take: unavailable}, windowResources: {entries: () => new Map().entries(), add: unavailable, get: unavailable, take: unavailable}} as unknown as CommandContext['webview'], attachments: {revealItemsInDirectory: unavailable}, updates: {check: unavailable, emit: unavailable, restart: unavailable}, dictionary: {get: unavailable}, download: {downloadDirectory: unavailable}, noteExport: {assetResolver: unavailable}, compile: new Proxy({}, {get: unavailable}) as CommandContext['compile'], confirmQuit: unavailable};
let backgroundInstanceId = randomUUID();
async function openBackground(): Promise<void> {
  if (!scenario.steps.some(step => step.background !== undefined)) return;
  const reply = await dispatchCoreCommand(context,'scenario-open','open_plugin_background_work',encodeJsonValue({packageKey:selected.packageKey,instanceId:backgroundInstanceId}));
  assert.ok(reply.ok,'background instance opens');
}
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
async function requestExact({capability, operation, payload, requestId}: {
  readonly capability: string; readonly operation: string; readonly payload?: Readonly<Record<string, ExactJson>>; readonly requestId?: string;
}): Promise<ExactJson> {
    const wire = {packageKey: selected!.packageKey, capability, operation, payload: payload ?? {}, valueFormat: 'exact-json', ...(requestId === undefined ? {} : {requestId})};
    const reply = await dispatchPluginOperation(context, `test-${operation}`, encodeJsonValue(wire));
    if (!reply.ok) {
      if (reply.error.kind === 'declared') throw Object.assign(new Error('operation rejected'), decodeJsonValue(reply.error.bytes));
      throw new Error(`runtime failure: ${JSON.stringify(reply.error)}`);
    }
    assert.equal(reply.result.kind, 'json');
    return decodeJsonValue(reply.result.bytes);
}
/** Object expectations are subsets; arrays require the exact length and order. */
function assertSubset(actual: unknown, expected: ExactJson, location: string): void {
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
/** Test-only seeding of a single cell in an adopted table of the disposable profile.
 * Names are validated, values are bound, and no arbitrary SQL or external path is accepted. */
async function fixtureCell(cell: FixtureCell, write: boolean): Promise<void> {
  const identifier = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9_]{0,127}$/u.test(value);
  const scalar = (value: unknown): value is string | number | null => value === null || typeof value === 'string'
    || typeof value === 'number' && Number.isSafeInteger(value);
  const blob = (value: unknown): value is {readonly bytes: readonly number[]} => typeof value === 'object' && value !== null
    && Object.keys(value).length === 1 && 'bytes' in value && Array.isArray(value.bytes) && value.bytes.length <= 1024 * 1024
    && value.bytes.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255);
  assert.ok(identifier(cell.table) && adoptedTables.includes(cell.table), 'fixture table must be adopted by the package');
  assert.ok(identifier(cell.column) && identifier(cell.keyColumn) && cell.column !== cell.keyColumn, 'invalid fixture columns');
  assert.ok(scalar(cell.key) && cell.key !== null && (scalar(cell.value) || blob(cell.value)), 'invalid fixture values');
  const expected = blob(cell.value) ? Buffer.from(cell.value.bytes) : cell.value;
  await store.query(async db => {
    if (write) {
      const result = await db.run(`update "${cell.table}" set "${cell.column}"=?1 where "${cell.keyColumn}"=?2`, [expected, cell.key]);
      assert.equal(result.changes, 1, 'fixture write must update exactly one row');
    } else {
      const row = await db.get(`select "${cell.column}" as fixture_value from "${cell.table}" where "${cell.keyColumn}"=?1`, [cell.key]);
      assert.ok(row && Object.hasOwn(row, 'fixture_value'), 'fixture row must exist');
      const actual = row.fixture_value instanceof Uint8Array ? Buffer.from(row.fixture_value) : row.fixture_value;
      assert.deepEqual(actual, expected, 'fixture cell must match');
    }
  });
}
/** Expand the validated temporary directory placeholders. */
function expand(value: Json): Json {
  if (value === '$OUTPUT') return outputDirectory;
  if (value === '$MISSING_OUTPUT') return path.join(root, 'missing-output');
  if (value === '$HTTP') {if (httpBase === undefined) throw new Error('Synthetic HTTP was not declared'); return httpBase;}
  if (Array.isArray(value)) return value.map(expand);
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expand(item)]));
  return value;
}
function leaf(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value !== '.' && value !== '..' && !/[\\/\0]/u.test(value);
}
async function inspectOutput(step: NonNullable<Step['inspectOutput']>): Promise<void> {
  const report = captured.get(step.capture);
  assert.ok(report !== null && typeof report === 'object' && !Array.isArray(report), 'output report must be an object');
  const directory = (report as Record<string, unknown>)[step.directoryField];
  assert.ok(leaf(directory), 'output directory must be a single path segment');
  assert.deepEqual(await readdir(outputDirectory), [directory], 'exactly the published directory remains');
  const folder = path.join(outputDirectory, directory);
  assert.ok((await lstat(folder)).isDirectory(), 'published directory must not be a symlink');
  for (const file of step.files) assert.ok(leaf(file.name), 'output file must be a single path segment');
  assert.deepEqual((await readdir(folder)).sort(), step.files.map(file => file.name).sort(), 'published files match exactly');
  for (const file of step.files) {
    const filePath = path.join(folder, file.name);
    assert.ok((await lstat(filePath)).isFile(), 'published file must not be a symlink');
    const text = await readFile(filePath, 'utf8');
    for (const part of file.contains ?? []) assert.ok(text.includes(part), `${file.name}: missing expected text`);
    for (const part of file.excludes ?? []) assert.ok(!text.includes(part), `${file.name}: unexpected text`);
    if (file.json !== undefined || file.arrayLengths !== undefined) {
      const value: unknown = JSON.parse(text);
      if (file.json !== undefined) assertSubset(value, file.json, file.name);
      for (const [key, expected] of Object.entries(file.arrayLengths ?? {})) {
        assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value));
        const list = (value as Record<string, unknown>)[key];
        assert.ok(Array.isArray(list), `${file.name}.${key}: expected array`);
        assert.equal(list.length, expected, `${file.name}.${key}: array length`);
      }
    }
  }
}
try {
  const checkSchema = async (): Promise<void> => {
    const schema = store.pluginSchema(pluginId);
    assert.ok(schema?.kind === 'ready', 'package schema is ready');
    assert.equal(schema.version, scenario.expectedMigration);
    if (legacyHistory !== undefined) await store.query(db => assertLegacyHistory(db, legacyHistory));
  };
  await checkSchema();
  await openBackground();
  for (const step of scenario.steps) {
    if (step.fixtureReject !== undefined) {
      await assert.rejects(fixtureCell(step.fixtureReject.cell, true), {message: step.fixtureReject.message}, step.name);
      continue;
    }
    if (step.fixtureWrite !== undefined) {await fixtureCell(step.fixtureWrite, true); continue;}
    if (step.fixtureExpect !== undefined) {await fixtureCell(step.fixtureExpect, false); continue;}
    if (step.inspectOutput !== undefined) {await inspectOutput(step.inspectOutput); continue;}
    if (step.retiredCommand !== undefined) {
      // This application has no catalog, data service or plugins attached.
      const emptyContext = {...context, application: newApplication()};
      const reply = await dispatchCoreCommand(emptyContext, 'retired', step.retiredCommand, Buffer.from('{}'));
      assert.equal(reply.ok, false, step.name);
      if (!reply.ok) {
        assert.equal(reply.error.kind, 'runtime', step.name);
        if (reply.error.kind === 'runtime') assert.equal(reply.error.failure.code, 'CORE_COMMAND_UNKNOWN', step.name);
      }
      await assert.rejects(executeCoreCommand(emptyContext, step.retiredCommand, Buffer.from('{}'), process.platform, true), UnknownCommandError, step.name);
      continue;
    }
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
      backgroundInstanceId = randomUUID(); await openBackground();
      await checkSchema();
      continue;
    }
    if (typeof step.name !== 'string' || typeof step.capability !== 'string' || (step.background === undefined && typeof step.operation !== 'string'))
      throw new Error('Invalid scenario operation');
    const request = {capability: step.capability, operation: step.operation ?? '', ...(step.payload === undefined ? {} : {payload: expand(step.payload) as Readonly<Record<string, Json>>}),
      ...(step.requestId === undefined ? {} : {requestId: step.requestId})};
    if (step.valueFormat !== undefined && step.valueFormat !== 'exact-json') throw new Error('Invalid scenario value format');
    const call = step.background !== undefined ? async () => {
      const background = step.background!;
      if (!background.name || (background.kind !== 'start' && background.kind !== 'wait') || step.valueFormat !== undefined) throw new Error('Invalid background scenario');
      const ticket = background.kind === 'wait' && background.ticket !== undefined ? captured.get(background.ticket) : undefined;
      if (background.kind === 'wait' && (ticket === null || typeof ticket !== 'object' || !('workId' in ticket) || typeof ticket.workId !== 'string'))
        throw new Error('Background ticket capture missing');
      const payload = background.kind === 'start'
        ? {packageKey:selected.packageKey,instanceId:backgroundInstanceId,capability:step.capability!,name:background.name,requestId:step.requestId,input:request.payload ?? {}}
        : {packageKey:selected.packageKey,capability:step.capability!,name:background.name,workId:(ticket as {workId:string}).workId};
      const reply = await dispatchCoreCommand(context, 'background-scenario', `${background.kind}_plugin_background_work`, encodeJsonValue(payload));
      if (!reply.ok) {
        if (reply.error.kind === 'declared') throw Object.assign(new Error('background work rejected'), JSON.parse(Buffer.from(reply.error.bytes).toString()));
        throw new Error(`runtime failure: ${JSON.stringify(reply.error)}`);
      }
      assert.equal(reply.result.kind,'json'); return JSON.parse(Buffer.from(reply.result.bytes).toString()) as unknown;
    } : step.valueFormat === 'exact-json'
      ? () => requestExact({...request, payload: exact(request.payload ?? {}) as Readonly<Record<string, ExactJson>>})
      : () => transport.request(request);
    if (step.errorCode !== undefined) {
      await assert.rejects(call(), (error: unknown) => {
        if ((error as {code?: string}).code !== step.errorCode) return false;
        if (step.errorExpect !== undefined) assertSubset(error, step.valueFormat === 'exact-json' ? exact(step.errorExpect) : step.errorExpect, step.name);
        return true;
      }, step.name);
      continue;
    }
    const result: unknown = await call();
    if (step.expect !== undefined) assertSubset(result, step.valueFormat === 'exact-json' ? exact(step.expect) : step.expect, step.name);
    if (step.equalTo !== undefined) {
      assert.ok(captured.has(step.equalTo), `${step.name}: missing capture`);
      assert.deepEqual(result, captured.get(step.equalTo), step.name);
    }
    if (step.capture !== undefined) captured.set(step.capture, result);
  }
  if (scenario.http !== undefined) {assert.equal(unexpectedHttp,false,'no unexpected HTTP requests'); assert.equal(httpRequests,scenario.http.expectedRequests,'HTTP request count');}
  console.log(JSON.stringify({status: 'passed', steps: scenario.steps.length, migration: scenario.expectedMigration}));
} finally {
  await service.shutdown();
  await store.sharedAgentConnection().close();
  await catalog[Symbol.asyncDispose]();
  runtime.close();
}
} finally {
  if (server !== undefined) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
  await rm(root, {recursive: true, force: true});
}
