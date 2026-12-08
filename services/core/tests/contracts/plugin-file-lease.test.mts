import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fstatSync} from 'node:fs';
import {access, chmod, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fixture, observeStats, waitFor, consume} from './plugin-file-lease-fixture.mts';
import type {RequestFileLease} from '../../src/plugin-data/file-results/lease.mts';

const CHILD = 'RESEARCH_ASSISTANT_FILE_LEASE_CHILD';
if (process.env[CHILD] !== '1') {
  test('request lease faults run in an owned private staging namespace', {timeout: 20_000}, async t => {
    const directory = await realpath(await mkdtemp(join(os.tmpdir(), 'ra-lease-contracts-')));
    const environment: NodeJS.ProcessEnv = {...process.env, TMPDIR: directory, [CHILD]: '1'}; delete environment.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, ['--no-experimental-strip-types', '--test', '--test-reporter=tap', fileURLToPath(import.meta.url)], {
      env: environment, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '', timedOut = false;
    child.stdout.on('data', chunk => {stdout += String(chunk);}); child.stderr.on('data', chunk => {stderr += String(chunk);});
    const timer = setTimeout(() => {timedOut = true; child.kill('SIGKILL');}, 15_000);
    try {
      const code = await new Promise<number | null>((resolve, reject) => {child.once('error', reject); child.once('close', resolve);});
      assert.equal(timedOut, false, stderr || stdout); assert.equal(code, 0, stderr || stdout);
      assert.match(stdout, /^# tests 8$/mu); assert.match(stdout, /^# fail 0$/mu);
      t.diagnostic(stdout);
    } finally {
      clearTimeout(timer);
      if (child.exitCode !== null || child.signalCode !== null) await rm(directory, {recursive: true, force: true});
    }
  });
} else {
  for (const failAt of [1, 2]) test(`initial file stat ${failAt} failure keeps the actual opened fd tracked and closed`, async t => {
    const f = await fixture(t), prototype = await f.prototype(), seen = new Set<number>(); let files = 0, failedFd: number | undefined;
    const failure = Object.assign(new Error('controlled lease fstat failure'), {code: 'EIO'});
    const observing = observeStats(t, prototype, (file, metadata) => {
      if (!f.directoryReady() || !metadata.isFile() || seen.has(file.fd)) return;
      seen.add(file.fd); files++;
      if (files === failAt) {failedFd = file.fd; throw failure;}
    });
    try {
      await assert.rejects(f.create(), cause => cause instanceof AggregateError && cause.errors.includes(failure));
      const fd = failedFd; assert.ok(fd !== undefined); assert.throws(() => fstatSync(fd), {code: 'EBADF'});
      const owner = f.owners[0]; assert.ok(owner); f.retainUnknown.add(owner);
      await assert.rejects(owner.close()); await access(f.directory());
    } finally {observing.restore();}
  });

  test('onCreated close prevents later file initialization and waits for its actual settlement', async t => {
    const f = await fixture(t); let closing: Promise<void> | undefined;
    await assert.rejects(f.create(undefined, owner => {closing = owner.close();}));
    assert.ok(closing); await closing;
    await assert.rejects(access(f.directory()), {code: 'ENOENT'});
  });

  test('close during first file stat retains its fd until initialization settles', async t => {
    const f = await fixture(t), prototype = await f.prototype();
    let release: (() => void) | undefined, entered = false, firstFd: number | undefined, owner: RequestFileLease | undefined;
    const gate = new Promise<void>(resolve => {release = resolve;});
    const observing = observeStats(t, prototype, async (file, metadata) => {
      if (!f.directoryReady() || entered || !metadata.isFile()) return; entered = true; firstFd = file.fd; await gate;
    });
    const creation = f.create(undefined, value => {owner = value;}); creation.catch(() => undefined);
    try {
      await waitFor(() => entered, 'actual first file stat must enter'); const actualOwner = owner, fd = firstFd;
      assert.ok(actualOwner && fd !== undefined);
      let closed = false; const closing = actualOwner.close().then(() => {closed = true;});
      await delay(10); assert.equal(closed, false); assert.ok(fstatSync(fd).isFile());
      release?.(); await assert.rejects(creation); await closing;
      assert.throws(() => fstatSync(fd), {code: 'EBADF'});
      await assert.rejects(access(f.directory()), {code: 'ENOENT'});
    } finally {release?.(); observing.restore(); await creation.catch(() => undefined);}
  });

  test('a same-user replacement directory and sentinel are never recursively deleted', async t => {
    const f = await fixture(t), lease = await f.create(), directory = f.directory(), original = `${directory}-original`;
    await rename(directory, original); await mkdir(directory, {mode: 0o700});
    const sentinel = join(directory, 'sentinel'); await writeFile(sentinel, 'keep');
    try {await assert.rejects(lease.close()); assert.equal(await readFile(sentinel, 'utf8'), 'keep');}
    finally {await rm(directory, {recursive: true, force: true}); await rename(original, directory);}
    await lease.close(); await assert.rejects(access(directory), {code: 'ENOENT'});
  });

  test('sealed input same-inode mutation is refused before verified EOF or output', async t => {
    const f = await fixture(t), lease = await f.create(), statement = await f.db.prepare("SELECT 'original'"); await statement.bind([]);
    try {
      await lease.openInput(statement);
      const name = (await readdir(f.directory())).find(value => value.endsWith('.input')); assert.ok(name);
      const input = join(f.directory(), name); await chmod(input, 0o600); await writeFile(input, 'changed');
      await assert.rejects(lease.readInput()); await assert.rejects(lease.appendOutput(Buffer.from('[]')));
    } finally {await statement.finalize();}
    await lease.close();
  });

  test('close keeps the actual input fd until a gated real SQLite worker finishes', async t => {
    const f = await fixture(t), lease = await f.create(), prototype = await f.prototype(), observedFds = new Set<number>();
    await f.db.exec("CREATE TABLE source(value TEXT); INSERT INTO source VALUES('retained')");
    const statement = await f.db.prepare('SELECT value FROM source'); await statement.bind([]);
    await f.db.exec('CREATE INDEX source_index ON source(value)');
    const signal = new SharedArrayBuffer(12), state = new Int32Array(signal);
    await f.db.observe([{action: 20, argument1: 'source', gate: {buffer: signal, entered: 0, released: 1, timedOut: 2, timeoutMs: 2000}}]);
    const observing = observeStats(t, prototype, (file, metadata) => {if (metadata.isFile()) observedFds.add(file.fd);});
    let opened = false; const opening = lease.openInput(statement); opening.then(() => {opened = true;}, () => {opened = true;});
    try {
      await waitFor(() => Atomics.load(state, 0) === 1, 'same statement must enter its real worker gate');
      let closed = false; const closing = lease.close().then(() => {closed = true;});
      await delay(10); assert.equal(opened, false); assert.equal(closed, false); assert.ok(observedFds.size > 0);
      for (const fd of observedFds) assert.ok(fstatSync(fd).isFile());
      Atomics.store(state, 1, 1); Atomics.notify(state, 1); await opening; await closing;
      assert.equal(Atomics.load(state, 2), 0); await assert.rejects(access(f.directory()), {code: 'ENOENT'});
    } finally {Atomics.store(state, 1, 1); Atomics.notify(state, 1); observing.restore(); await opening.catch(() => undefined); await statement.finalize(); await f.db.observe(null);}
  });

  test('Core budgets include input row headers and output bytes before any successful seal', async t => {
    const f = await fixture(t), lease = await f.create({inputBytes: 9, outputBytes: 2});
    const statement = await f.db.prepare("SELECT ''"); await statement.bind([]);
    try {
      await lease.openInput(statement); await consume(lease);
      await assert.rejects(lease.appendOutput(Buffer.from('[0]')));
      await lease.appendOutput(Buffer.from('[]')); assert.deepEqual(await lease.seal(), []);
    } finally {await statement.finalize();}
    await lease.close();
    const limited = await f.create({inputBytes: 8, outputBytes: 2}), again = await f.db.prepare("SELECT ''"); await again.bind([]);
    try {await assert.rejects(limited.openInput(again), /SQLITE_COLUMN_STREAM_LIMIT/u);} finally {await again.finalize();}
    await limited.close();
  });
}
