import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir, mkdtemp, readFile, readdir, realpath, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {BootstrapResources} from '../../src/app/bootstrap-resources.mts';
import {sources} from '../../src/app/core-sources.mts';
import type {DesktopInitialization} from '../../src/app/electron-protocol.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {createConversation} from '../../src/agent/repository/journal.mts';

assert.equal(process.platform, 'darwin'); assert.equal(process.arch, 'arm64');
// This acceptance must exercise the App's default resource, including fixture
// creation and both real Core processes, without inheriting a shell workaround.
delete process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY;
const root = await realpath('.'), bundle = await realpath('.tmp/Research Assistant Dev.app');
assert.ok(bundle.startsWith(path.join(root, '.tmp') + path.sep));
assert.equal(execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', path.join(bundle, 'Contents/Info.plist')], {encoding: 'utf8'}).trim(), 'com.bowenxu.research-assistant.dev');
const rendererRoot = path.join(bundle, 'Contents/Resources/app/renderer');
const rendererReceipt: unknown = JSON.parse(await readFile(path.join(rendererRoot, 'source-receipt.json'), 'utf8'));
assert.ok(rendererReceipt !== null && typeof rendererReceipt === 'object' && 'pending' in rendererReceipt && Array.isArray(rendererReceipt.pending));
assert.ok(!rendererReceipt.pending.includes('browser-note-query-runtime'));
assert.ok(rendererReceipt.pending.includes('browser-note-query-packaged-cold-install'));
assert.ok((await readdir(path.join(rendererRoot, 'assets'))).some(name => name.startsWith('icu_collator-') && name.endsWith('.wasm')));
const parent = path.join(root, '.tmp/stages-3/electron-core'); await mkdir(parent, {recursive: true});
const directory = await mkdtemp(path.join(parent, 'profile-')), output = path.join(directory, 'result.json');
const options: DesktopInitialization = {identifier: 'com.bowenxu.research-assistant.dev', version: '0.8.0', isDebugBuild: false, usesDevelopmentData: true,
  paths: {data: path.join(directory, 'data'), configuration: path.join(directory, 'configuration'), cache: path.join(directory, 'cache'),
    home: path.join(directory, 'home'), resources: path.join(bundle, 'Contents/Resources/app'), development: directory}};
const plugins = path.join(directory, 'plugins'); await mkdir(plugins);
const application = {...options, appDataDirectory: () => options.paths.data, appConfigurationDirectory: () => options.paths.configuration, runtimeEvents: new RuntimeEvents(() => undefined)};
// The disposable fixture disables Docling in the original persisted settings.
// Product defaults and the real bootstrap remain unchanged.
process.env.RESEARCH_ASSISTANT_DEVELOPMENT_DATA_DIRECTORY = options.paths.data;
process.env.RESEARCH_ASSISTANT_RUNTIME_PLUGIN_DIRECTORY = plugins;
const conversation = randomUUID();
{await using owner = new BootstrapResources(); const store = await owner.openStore(application, sources()), db = await store.connection();
  try {await db.raw.run('update docling_settings set enabled=0 where id=1'); await createConversation(db.raw, conversation, 'Electron original Core persisted input');} finally {await db.close();}}
await writeFile(path.join(directory, 'core-initialization.json'), JSON.stringify(options));
await writeFile(path.join(directory, 'core-test-conversation.json'), JSON.stringify({conversationId: conversation}));
const environment: NodeJS.ProcessEnv = {...process.env, RA_DEVELOPMENT_DATA_DIRECTORY: directory, RA_MIGRATION_OUTPUT: output, ORT_DISABLE_TELEMETRY: '1'};
delete environment.RESEARCH_ASSISTANT_CREDENTIALS_PATH;
const child = spawn(path.join(bundle, 'Contents/MacOS/Electron'), ['--verify-core-bootstrap'], {env: environment, stdio: ['ignore', 'pipe', 'pipe']});
let diagnostic = '';
for (const stream of [child.stdout, child.stderr]) stream.on('data', value => {diagnostic = (diagnostic + String(value)).slice(-8000);});
const code = await new Promise<number | null>((resolve, reject) => {
  const timer = setTimeout(() => {child.kill('SIGKILL'); reject(new Error('ELECTRON_CORE_TIMEOUT: ' + diagnostic));}, 90_000);
  child.once('error', cause => {clearTimeout(timer); reject(cause);}); child.once('exit', value => {clearTimeout(timer); resolve(value);});
});
assert.equal(code, 0, diagnostic);
const result: unknown = JSON.parse(await readFile(output, 'utf8'));
assert.ok(result !== null && typeof result === 'object' && 'status' in result && result.status === 'passed');
{await using owner = new BootstrapResources(); const store = await owner.openStore(application, sources()), db = await store.connection();
  try {assert.equal((await db.raw.get('select title from agent_conversations where id=?1', conversation))?.title, 'Electron original Core persisted input'); assert.equal((await db.raw.get('select enabled from docling_settings where id=1'))?.enabled, 0);
    assert.equal((await db.raw.get('select title from research_projects where title=?1', 'Electron transported project'))?.title, 'Electron transported project');
    assert.equal((await db.raw.get('select title from research_projects where title=?1', 'Renderer transported project'))?.title, 'Renderer transported project');
  } finally {await db.close();}}
console.log(JSON.stringify({status: 'passed', output, coldReopen: true}));
const nativeOutput = path.join(directory, 'native-result.json');
const native = spawn(path.join(bundle, 'Contents/MacOS/Electron'), ['--verify-native-start'], {
  env: {...environment, RA_MIGRATION_OUTPUT: nativeOutput}, stdio: ['ignore', 'pipe', 'pipe'],
});
let nativeDiagnostic = '';
for (const stream of [native.stdout, native.stderr]) stream.on('data', value => {nativeDiagnostic = (nativeDiagnostic + String(value)).slice(-8000);});
const nativeCode = await new Promise<number | null>((resolve, reject) => {
  const timer = setTimeout(() => {native.kill('SIGKILL'); reject(new Error('ELECTRON_NATIVE_START_TIMEOUT: ' + nativeDiagnostic));}, 90_000);
  native.once('error', cause => {clearTimeout(timer); reject(cause);}); native.once('exit', value => {clearTimeout(timer); resolve(value);});
});
assert.equal(nativeCode, 0, nativeDiagnostic);
const nativeResult: unknown = JSON.parse(await readFile(nativeOutput, 'utf8'));
assert.ok(nativeResult !== null && typeof nativeResult === 'object' && 'productionRuntime' in nativeResult && nativeResult.productionRuntime === 'desktop');
{await using owner = new BootstrapResources(); const store = await owner.openStore(application, sources()), db = await store.connection();
  try {assert.equal((await db.raw.get('select title from note_pages where title=?1', 'Native gateway note'))?.title, 'Native gateway note');} finally {await db.close();}}
console.log(JSON.stringify({status: 'passed', nativeOutput, productionQuit: true, coldReopen: true}));
