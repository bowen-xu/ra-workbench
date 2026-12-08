import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {Worker} from 'node:worker_threads';
import {mkdtemp, open, realpath, rm} from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {WorkerConnection} from '../../src/storage/native-sqlite/worker-connection.mts';
import {record} from '../../src/storage/native-sqlite/worker-protocol.mts';
import type {TextColumnStreamResult} from '../../src/storage/connection.mts';
import {libraryPath} from './sqlite-text-column-stream-fixture.mts';

const CHILD = 'RESEARCH_ASSISTANT_COLUMN_FAULT_CHILD';
if (process.env[CHILD] === '1') {
  // No application, provider, plugin process or external database is opened.
  const directory = await mkdtemp(join(os.tmpdir(), 'scalar-fault-'));
  const file = await open(join(directory, 'lease'), 'wx+', 0o600);
  const db = await WorkerConnection.open(join(directory, 'data.sqlite'), {libraryPath});
  let actual: Worker | undefined, frame: Record<string, unknown> | undefined, exited = false;
  let work: Promise<TextColumnStreamResult> | undefined, settled = false, closeRejected = false, released = false;
  const emit = Worker.prototype.emit, post = Worker.prototype.postMessage;
  const release = (): void => {
    if (actual === undefined || frame === undefined || released) return;
    // Test-owned recovery uses the original valid callback frame and existing
    // close command. This is not a new product recovery/SQL interface.
    emit.call(actual, 'message', frame);
    post.call(actual, {id: 1_000_000_000, command: {op: 'close'}}); released = true;
  };
  try {
    db.function('column_fault', {}, () => 'text');
    const statement = await db.prepare('SELECT column_fault()'); await statement.bind([]);
    Worker.prototype.emit = function(event: string | symbol, ...args: unknown[]): boolean {
      const value = args[0];
      if (event === 'message' && record(value) && value.kind === 'scalar' && frame === undefined) {
        actual = this; frame = value; this.once('exit', () => {exited = true;});
        return emit.call(this, event, {...value, args: null});
      }
      return emit.call(this, event, ...args);
    };
    work = statement.streamTextColumn(file.fd); work.then(() => {settled = true;}, () => {settled = true;});
    const deadline = Date.now() + 2000;
    while (frame === undefined) {assert.ok(Date.now() < deadline); await delay(1);}
    const closing = db.close(); closing.catch(() => {closeRejected = true;});
    await delay(40);
    assert.equal(settled, false); assert.equal(closeRejected, true); assert.equal(exited, false);
    assert.ok(frame.signal instanceof SharedArrayBuffer && frame.signal.byteLength === 4);
    assert.equal(Atomics.load(new Int32Array(frame.signal), 0), 0); assert.equal((await file.stat()).size, 0);
    release();
    await assert.rejects(work, /SQLITE_WORKER_SCALAR_INVALID/u);
    await assert.rejects(closing, /SQLITE_WORKER_SCALAR_INVALID/u); assert.equal(exited, true);
    console.log(JSON.stringify({streamRetained: true, fdRetained: true, closeRejectedWithoutCleanup: true,
      callbackInitiallyUnnotified: true, manualOriginalNotificationAndCloseExited: true, automaticRecovery: false}));
  } finally {
    Worker.prototype.emit = emit; release();
    await work?.catch(() => undefined); await db.close().catch(() => undefined);
    await file.close(); await rm(directory, {recursive: true, force: true});
  }
} else {
  test('scalar protocol fault retains the fd until actual worker exit (bounded isolated probe)', {timeout: 8000}, async () => {
    const directory = await realpath(await mkdtemp(join(os.tmpdir(), 'ra-column-fault-')));
    const environment: NodeJS.ProcessEnv = {...process.env, [CHILD]: '1', TMPDIR: directory}; delete environment.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, ['--no-experimental-strip-types', fileURLToPath(import.meta.url)], {
      env: environment, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '', timedOut = false;
    child.stdout.on('data', chunk => {stdout += String(chunk);}); child.stderr.on('data', chunk => {stderr += String(chunk);});
    const timer = setTimeout(() => {timedOut = true; child.kill('SIGKILL');}, 5000);
    try {
      const code = await new Promise<number | null>((resolve, reject) => {child.once('error', reject); child.once('close', resolve);});
      assert.equal(timedOut, false, stderr); assert.equal(code, 0, stderr);
      const observed: unknown = JSON.parse(stdout);
      assert.deepEqual(observed, {streamRetained: true, fdRetained: true, closeRejectedWithoutCleanup: true,
        callbackInitiallyUnnotified: true, manualOriginalNotificationAndCloseExited: true, automaticRecovery: false});
    } finally {
      clearTimeout(timer);
      // The child's actual close was observed before deleting its synthetic
      // namespace. Only this owned Node process (and its threads) is killed.
      if (child.exitCode !== null || child.signalCode !== null) await rm(directory, {recursive: true, force: true});
    }
  });
}
