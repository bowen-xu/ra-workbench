import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {mkdir, readFile, realpath} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const bundle = await realpath(path.join(root, '.tmp/Research Assistant Dev.app'));
assert.ok(bundle.startsWith(path.join(root, '.tmp') + path.sep));
const identifier = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier',
  path.join(bundle, 'Contents/Info.plist')], {encoding: 'utf8'}).trim();
assert.equal(identifier, 'com.bowenxu.research-assistant.dev');
const directory = path.join(root, '.tmp/stages-1-2/electron');
await mkdir(directory, {recursive: true});
const output = path.join(directory, 'result.json');
const child = spawn(path.join(bundle, 'Contents/MacOS/Electron'), [], {
  env: {...process.env, RA_MIGRATION_VERIFY: '1', RA_MIGRATION_OUTPUT: output,
    RA_DEVELOPMENT_DATA_DIRECTORY: path.join(directory, `profile-${process.pid}`)},
  stdio: ['ignore', 'pipe', 'pipe'],
});
let diagnostics = '';
child.stdout.on('data', chunk => {diagnostics = (diagnostics + String(chunk)).slice(-10000);});
child.stderr.on('data', chunk => {diagnostics = (diagnostics + String(chunk)).slice(-10000);});
const code = await new Promise<number | null>((resolve, reject) => {
  const timer = setTimeout(() => {child.kill('SIGKILL'); reject(new Error('ELECTRON_CONTRACT_TIMEOUT: ' + diagnostics));}, 60000);
  child.once('error', error => {clearTimeout(timer); reject(error);});
  child.once('exit', value => {clearTimeout(timer); resolve(value);});
});
assert.equal(code, 0, diagnostics);
const result = JSON.parse(await readFile(output, 'utf8'));
assert.equal(result.checks.productionWorkbenchMounted, true, JSON.stringify(result.checks));
assert.equal(result.checks.nodeGlobalsAbsent, true);
assert.deepEqual(result.checks.bridgeMethods, ['ping', 'protocolVersion', 'subscribeStatus']);
assert.equal(result.checks.response.core.state, 'ready');
assert.notEqual(result.checks.response.processId, result.checks.response.core.processId);
assert.ok(result.checks.statuses.length >= 1);
assert.equal(result.coreExitCode, 0);
assert.equal(result.nativeChecks.status, 'passed', JSON.stringify(result.nativeChecks));
assert.equal(result.queryChecks.status, 'passed', JSON.stringify(result.queryChecks));
assert.equal(result.queryChecks.nodeWebBytesEqual, true);
assert.equal(result.queryChecks.count, 292);
assert.ok(result.printedBytes > 1000);
assert.equal(result.credentials.encryptionAvailable, true);
assert.equal(result.credentials.roundtrip, true);
console.log(JSON.stringify({status: 'passed', electron: result.checks.response.versions.electron,
  elapsedMs: result.elapsedMs, output}));
