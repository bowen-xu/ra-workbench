/** All original native_acceptance_pause/tests.rs cases; no listener is started by this migration. */
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createConnection, type Socket} from 'node:net';
import {setImmediate as yieldNow} from 'node:timers/promises';
import {Gate, EndpointName, fileName} from '../../../src/native-acceptance-pause.mts';
import {ModelError} from '@research-assistant/agent-core/model';
import {exists} from './service-original-fixture.mts';
async function privateDirectory(t: TestContext): Promise<string> {const root = await fs.mkdtemp('/private/tmp/native-acceptance-'); await fs.chmod(root, 0o700); t.after(() => fs.rm(root, {recursive: true, force: true})); return root;}
async function writeByte(client: Socket, byte: number): Promise<void> {await new Promise<void>((resolve, reject) => client.write(Buffer.from([byte]), cause => cause ? reject(cause) : resolve()));}
async function connect(endpoint: string): Promise<Socket> {const client = createConnection(endpoint); await new Promise<void>((resolve, reject) => {client.once('connect', resolve); client.once('error', reject);}); return client;}
const unix = {skip: process.platform === 'win32'};
const code = (expected: string) => (cause: unknown) => cause instanceof ModelError && cause.code === expected;

test('response_stays_pending_until_explicit_release_and_removes_endpoint', unix, async t => {
  const root = await privateDirectory(t);
  const gate = await Gate.bind(root, EndpointName.ModelResponse), endpoint = path.join(root, fileName(EndpointName.ModelResponse));
  assert.equal((await fs.stat(endpoint)).mode & 0o777, 0o600);
  let complete = false; const waiting = gate.wait(2000).then(() => {complete = true;}); await yieldNow(); assert.equal(complete, false);
  const client = await connect(endpoint); t.after(() => client.destroy()); await writeByte(client, 1); await waiting; assert.equal(await exists(endpoint), false);
});
test('cancellation_timeout_and_invalid_release_do_not_leave_a_listener', unix, async t => {
  const root = await privateDirectory(t), endpoint = path.join(root, fileName(EndpointName.ModelResponse));
  const first = await Gate.bind(root, EndpointName.ModelResponse), cancellation = new AbortController(); let complete = false;
  const waiting = first.wait(2000, cancellation.signal).finally(() => {complete = true;}); await yieldNow(); assert.equal(complete, false);
  cancellation.abort(); await assert.rejects(waiting); assert.equal(await exists(endpoint), false);
  const timed = await Gate.bind(root, EndpointName.ModelResponse); await assert.rejects(timed.wait(0), code('Unavailable')); assert.equal(await exists(endpoint), false);
  const invalid = await Gate.bind(root, EndpointName.ModelResponse), client = await connect(endpoint); t.after(() => client.destroy()); await writeByte(client, 0);
  await assert.rejects(invalid.wait(2000), code('InvalidRequest')); assert.equal(await exists(endpoint), false);
});
test('public_directories_and_existing_files_or_symlinks_are_rejected', unix, async t => {
  const root = await privateDirectory(t), endpoint = path.join(root, fileName(EndpointName.ModelResponse)); await fs.chmod(root, 0o755);
  await assert.rejects(Gate.bind(root, EndpointName.ModelResponse), code('InvalidRequest')); await fs.chmod(root, 0o700); await fs.writeFile(endpoint, 'existing');
  await assert.rejects(Gate.bind(root, EndpointName.ModelResponse), code('InvalidRequest')); assert.deepEqual(await fs.readFile(endpoint), Buffer.from('existing'));
  await fs.unlink(endpoint); const target = path.join(root, 'target'); await fs.writeFile(target, 'unchanged'); await fs.symlink(target, endpoint);
  await assert.rejects(Gate.bind(root, EndpointName.ModelResponse), code('InvalidRequest')); assert.equal((await fs.lstat(endpoint)).isSymbolicLink(), true); assert.deepEqual(await fs.readFile(target), Buffer.from('unchanged'));
});
