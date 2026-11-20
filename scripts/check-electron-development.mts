import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import type {DesktopInitialization} from '../services/core/src/app/electron-protocol.mts';
import {startElectronDevelopment, type DevelopmentEvent} from './electron-development.mts';

const root = fileURLToPath(new URL('../', import.meta.url));
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('DESKTOP_DEV_ACCEPTANCE_PLATFORM_UNVERIFIED');
// Required before every disposable native debugging session. No installer,
// model preparation or provider operation is part of this check.
execFileSync(process.execPath, ['scripts/bundle-development.mts'], {cwd: root, stdio: 'inherit'});
const directory = path.join(root, '.tmp/stages-3/desktop-development'); await mkdir(directory, {recursive: true});
const profile = await mkdtemp(path.join(directory, 'profile-'));
const initialization: DesktopInitialization = {identifier: 'com.bowenxu.research-assistant.dev', version: '0.8.0', isDebugBuild: false, usesDevelopmentData: true,
  paths: {data: path.join(profile, 'data'), configuration: path.join(profile, 'configuration'), cache: path.join(profile, 'cache'), home: path.join(profile, 'home'),
    resources: path.join(root, '.tmp/Research Assistant Dev.app/Contents/Resources/app'), development: profile}};
await writeFile(path.join(profile, 'core-initialization.json'), JSON.stringify(initialization));
const environment: NodeJS.ProcessEnv = {...process.env, RESEARCH_ASSISTANT_DEVELOPMENT_DATA_DIRECTORY: initialization.paths.data,
  RESEARCH_ASSISTANT_RUNTIME_PLUGIN_DIRECTORY: path.join(profile, 'plugins')};
delete environment.RESEARCH_ASSISTANT_SQLITE_LIBRARY; delete environment.RESEARCH_ASSISTANT_CREDENTIALS_PATH;
delete process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY; delete process.env.RESEARCH_ASSISTANT_CREDENTIALS_PATH;
const preparation = path.join(profile, 'prepare.mjs');
await writeFile(preparation, `
  import {readFile} from 'node:fs/promises';
  import {BootstrapResources} from ${JSON.stringify(pathToFileURL(path.join(root, 'services/core/lib/src/app/bootstrap-resources.mjs')).href)};
  import {sources} from ${JSON.stringify(pathToFileURL(path.join(root, 'services/core/lib/src/app/core-sources.mjs')).href)};
  import {RuntimeEvents} from ${JSON.stringify(pathToFileURL(path.join(root, 'services/core/lib/src/runtime-events.mjs')).href)};
  const options=JSON.parse(await readFile(${JSON.stringify(path.join(profile, 'core-initialization.json'))},'utf8'));
  const application={...options,appDataDirectory:()=>options.paths.data,appConfigurationDirectory:()=>options.paths.configuration,runtimeEvents:new RuntimeEvents(()=>undefined)};
  await using resources=new BootstrapResources();const store=await resources.openStore(application,sources()),database=await store.connection();
  try{await database.raw.run('update docling_settings set enabled=0 where id=1');}finally{await database.close();}
`);
execFileSync(process.execPath, ['--no-experimental-strip-types', preparation], {cwd: root, env: environment, stdio: 'inherit'});

const port = await new Promise<number>((resolve, reject) => {
  const socket = createServer(); socket.once('error', reject); socket.listen(0, '127.0.0.1', () => {
    const address = socket.address(); if (address === null || typeof address === 'string') {socket.close(); reject(new Error('DESKTOP_DEV_PORT_MISSING')); return;}
    socket.close(cause => cause ? reject(cause) : resolve(address.port));
  });
});
const events: DevelopmentEvent[] = [];
const owner = await startElectronDevelopment({root, profile, port, verify: true, onEvent: event => events.push(event)});
let terminal: number | undefined; void owner.finished.then(code => {terminal = code;});
const ready = () => events.filter(event => event.kind === 'ready');
async function until<T>(read: () => Promise<T | undefined> | T | undefined, label: string, timeout = 90000): Promise<T> {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {if (terminal !== undefined) throw new Error('DESKTOP_DEV_ACCEPTANCE_EARLY_EXIT: ' + terminal); const result = await read(); if (result !== undefined) return result; await new Promise(resolve => setTimeout(resolve, 50));}
  throw new Error('DESKTOP_DEV_ACCEPTANCE_TIMEOUT: ' + label);
}
function record(value: unknown): Record<string, unknown> {assert.ok(typeof value === 'object' && value !== null); return value as Record<string, unknown>;}
const style = path.join(root, 'apps/web/src/core/styles.css'), backend = path.join(root, 'services/core/src/app/sqlite-library-resource.mts');
const originalStyle = await readFile(style), originalBackend = await readFile(backend);
const changedStyle = Buffer.concat([originalStyle, Buffer.from('\n:root { --desktop-dev-acceptance: migration-hmr; }\n')]);
let changedBackend: Buffer | undefined, blocked = false;
let result: Record<string, unknown> | undefined;
async function restore(file: string, original: Buffer, changed: Buffer | undefined): Promise<void> {
  if (changed === undefined) return;
  const current = await readFile(file);
  if (current.equals(original)) return;
  if (!current.equals(changed)) throw new Error('DESKTOP_DEV_SOURCE_CHANGED_DURING_CHECK: ' + file);
  await writeFile(file, original);
}
try {
  const first = await until(() => ready()[0], 'initial application');
  const status = record(await owner.verify('status')); assert.equal(status.mode, 'desktop'); assert.equal(status.nodeGlobalsAbsent, true);
  await until(() => owner.server.ws.clients.size > 0 ? true : undefined, 'Vite websocket');
  const note = record(await owner.verify('create-note')); assert.equal(typeof note.pageId, 'string');
  await writeFile(style, changedStyle);
  await until(async () => record(await owner.verify('status')).css === 'migration-hmr' ? true : undefined, 'production CSS HMR');
  assert.equal(ready().length, 1); assert.equal(ready()[0]?.coreProcessId, first.coreProcessId);
  await restore(style, originalStyle, changedStyle);
  await until(async () => record(await owner.verify('status')).css === '' ? true : undefined, 'production CSS restore');
  changedBackend = Buffer.concat([originalBackend, Buffer.from('\nconst __development_type_error__: number = "synthetic";\n')]);
  await writeFile(backend, changedBackend);
  await until(() => events.some(event => event.kind === 'build-error') ? true : undefined, 'compiler failure');
  assert.equal(ready().length, 1); assert.equal(record(await owner.verify('read-note', String(note.pageId))).title, note.title);
  await owner.verify('block-quit'); blocked = true;
  changedBackend = Buffer.concat([originalBackend, Buffer.from('\n// Synthetic Core development acceptance edit.\n')]);
  await writeFile(backend, changedBackend);
  await until(async () => Number(record(await owner.verify('status')).blockedQuit) > 0 ? true : undefined, 'original save gate');
  assert.equal(ready().length, 1); assert.equal(record(await owner.verify('read-note', String(note.pageId))).title, note.title);
  await owner.verify('release-quit'); blocked = false;
  const second = await until(() => ready()[1], 'replacement application');
  assert.notEqual(second.coreProcessId, first.coreProcessId); assert.notEqual(second.generation, first.generation);
  assert.equal(record(await owner.verify('read-note', String(note.pageId))).title, note.title);
  result = {status: 'passed', profile, frontendHmrWithoutCoreRestart: true, failedBuildRetainedApplication: true,
    originalSaveGateBlockedRestart: true, coldReopenPreservedNote: true, firstCoreProcessId: first.coreProcessId, secondCoreProcessId: second.coreProcessId};
} finally {
  if (blocked) {await owner.verify('release-quit'); blocked = false;}
  const drained = owner.close();
  await restore(style, originalStyle, changedStyle); await restore(backend, originalBackend, changedBackend);
  await drained;
}
if (result === undefined) throw new Error('DESKTOP_DEV_ACCEPTANCE_RESULT_MISSING');
result.gracefulFinalExit = true;
await writeFile(path.join(directory, 'latest-result.json'), JSON.stringify(result, null, 2) + '\n'); console.log(JSON.stringify(result));
