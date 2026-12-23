import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import type {Stats, BigIntStats, StatOptions} from 'node:fs';
import {open, access, mkdtemp, realpath, rm, unlink, writeFile, readFile, type FileHandle} from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {PipeProcess, type ProcessSpec} from '../../src/agent/process.mts';
import {PluginBackend} from '../../src/plugin-data/backend.mts';
import {PluginDataError} from '../../src/plugin-data/errors.mts';
import {StagingSession, TemporaryDirectory} from '../../src/runtime-plugins/native/staging.mts';
import {BACKEND_DIRECTORY_PREFIX, BackendStagingOwner, backendDirectoryMayBeInUse} from '../../src/runtime-plugins/native/staging-backend.mts';
import {start} from './plugin-data-fixture.mts';
import {backendFixture, captureBackend, failTermination, restoreChild, advancing} from './plugin-backend-retention-fixture.mts';

const CHILD = 'RESEARCH_ASSISTANT_BACKEND_RETENTION_CHILD';

if (process.env[CHILD] !== '1') {
  test('backend retention contracts use real children and a private staging namespace', {timeout: 60_000}, async t => {
    const directory = await realpath(await mkdtemp(join(os.tmpdir(), 'ra-backend-retention-')));
    const environment: NodeJS.ProcessEnv = {...process.env, TMPDIR: directory, [CHILD]: '1'};
    delete environment.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, ['--no-experimental-strip-types', '--test', '--test-reporter=tap', fileURLToPath(import.meta.url)], {
      env: environment, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', value => {stdout += String(value);});
    child.stderr.on('data', value => {stderr += String(value);});
    const closed = new Promise<number | null>((resolve, reject) => {child.once('error', reject); child.once('close', resolve);});
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      // An unsuccessful helper may still own resources; preserve that private
      // directory for diagnosis instead of removing a live child's staging.
      if (await closed.catch(() => null) === 0) await rm(directory, {recursive: true, force: true});
    });
    const code = await closed;
    assert.equal(code, 0, stderr || stdout);
    assert.match(stdout, /the actual service retains a startup owner when handshake and child cleanup both fail/u);
    assert.match(stdout, /^# tests 17$/mu);
    assert.match(stdout, /^# fail 0$/mu);
    t.diagnostic(stdout);
  });
} else {
  test('an injected close failure retains live staging until test-owned teardown confirms closure', async t => {
    const {f, catalog, data, heartbeat} = await backendFixture(t);
    const {backend, process: observed} = await captureBackend(t, () => PluginBackend.start(catalog, data));
    f.closers.push(async () => {restoreChild(observed.child); await backend[Symbol.asyncDispose]();});
    await advancing(heartbeat);
    const failure = Object.assign(new Error('controlled termination failure'), {code: 'EPERM'});
    failTermination(observed.child, failure);
    await assert.rejects(backend[Symbol.asyncDispose](), cause => cause === failure);
    process.kill(observed.child.processId(), 0); await advancing(heartbeat); await access(observed.directory);
    await catalog[Symbol.asyncDispose]();
    const collector = await StagingSession.openIn(await realpath(os.tmpdir()));
    try {
      await access(observed.directory); process.kill(observed.child.processId(), 0); await advancing(heartbeat);
      assert.equal(await backendDirectoryMayBeInUse(observed.directory), true);
    } finally {await collector[Symbol.asyncDispose]();}
    restoreChild(observed.child); await backend[Symbol.asyncDispose]();
    assert.notEqual(observed.child.exit(), null); await assert.rejects(access(observed.directory), {code: 'ENOENT'});
  });

  test('concurrent backend closes keep staging until the one actual close completes', async t => {
    const {f, catalog, data} = await backendFixture(t);
    const {backend, process: observed} = await captureBackend(t, () => PluginBackend.start(catalog, data));
    const dispose = observed.child[Symbol.asyncDispose].bind(observed.child);
    let release: (() => void) | undefined, entered: (() => void) | undefined, calls = 0;
    const gate = new Promise<void>(resolve => {release = resolve;}), ready = new Promise<void>(resolve => {entered = resolve;});
    Object.defineProperty(observed.child, Symbol.asyncDispose, {configurable: true, value: async () => {
      calls++; entered?.(); await gate; await dispose();
    }});
    f.closers.push(async () => {release?.(); restoreChild(observed.child); await backend[Symbol.asyncDispose]();});
    const first = backend[Symbol.asyncDispose](), second = backend[Symbol.asyncDispose]();
    await ready; assert.equal(calls, 1); await access(observed.directory);
    release?.(); await Promise.all([first, second]); assert.equal(calls, 1);
    restoreChild(observed.child); assert.notEqual(observed.child.exit(), null);
    await assert.rejects(access(observed.directory), {code: 'ENOENT'});
    await backend[Symbol.asyncDispose]();
  });

  test('the actual service retains a failed backend instead of starting a replacement', async t => {
    const {f} = await backendFixture(t), app = await start(t, f);
    const selected = app.packages[0]; assert.ok(selected);
    let backend: PluginBackend | undefined;
    const begin = PluginBackend.start;
    const started = t.mock.method(PluginBackend, 'start', async (...args: Parameters<typeof PluginBackend.start>) => {
      const result = await begin(...args); backend = result; return result;
    });
    const request = () => app.service.run({packageKey: selected.packageKey, capability: 'sample.storage', operation: 'ping', payload: {}});
    const captured = await captureBackend(t, async () => {await request(); assert.ok(backend); return backend;});
    started.mock.restore();
    f.closers.push(async () => {restoreChild(captured.process.child); await captured.backend[Symbol.asyncDispose]();});
    const failure = Object.assign(new Error('controlled service close failure'), {code: 'EPERM'});
    failTermination(captured.process.child, failure); captured.backend.end();
    const spawnAgain = t.mock.method(PipeProcess, 'spawn', () => {assert.fail('an unsettled prior backend must block replacement');});
    try {
      await assert.rejects(request(), cause => cause === failure);
      await assert.rejects(app.service.shutdown(), AggregateError);
      await access(captured.process.directory); process.kill(captured.process.child.processId(), 0);
      restoreChild(captured.process.child); await app.service.shutdown();
      assert.notEqual(captured.process.child.exit(), null);
      await assert.rejects(access(captured.process.directory), {code: 'ENOENT'});
    } finally {spawnAgain.mock.restore();}
  });

  test('the actual service retains a startup owner when handshake and child cleanup both fail', async t => {
    const {f, heartbeat} = await backendFixture(t), app = await start(t, f);
    const selected = app.packages[0]; assert.ok(selected);
    const failure = Object.assign(new Error('controlled startup close failure'), {code: 'EPERM'});
    const handshakeFailure = new Error('controlled startup handshake failure');
    let observed: {readonly child: PipeProcess; readonly directory: string} | undefined;
    const originalSpawn = PipeProcess.spawn;
    const spawning = t.mock.method(PipeProcess, 'spawn', (spec: ProcessSpec) => {
      assert.equal(observed, undefined, 'an unsettled startup owner must block replacement');
      const tuple = originalSpawn(spec); observed = {child: tuple[0], directory: spec.directory};
      failTermination(observed.child, failure); return tuple;
    });
    const receiving = t.mock.method(PluginBackend.prototype, 'receive', async () => {
      await advancing(heartbeat); throw handshakeFailure;
    });
    const request = () => app.service.run({packageKey: selected.packageKey, capability: 'sample.storage', operation: 'ping', payload: {}});
    f.closers.push(async () => {
      spawning.mock.restore(); receiving.mock.restore();
      if (observed !== undefined) restoreChild(observed.child);
      await app.service.shutdown();
    });
    try {
      await assert.rejects(request(), cause => cause instanceof PluginDataError && cause.code === 'plugin_backend_start_failed');
      assert.ok(observed); process.kill(observed.child.processId(), 0); await advancing(heartbeat);
      await assert.rejects(request(), cause => cause === failure);
      assert.equal(spawning.mock.callCount(), 1);
      await assert.rejects(app.service.shutdown(), AggregateError);
      await access(observed.directory); process.kill(observed.child.processId(), 0); await advancing(heartbeat);
      restoreChild(observed.child); receiving.mock.restore(); await app.service.shutdown();
      assert.notEqual(observed.child.exit(), null);
      await assert.rejects(access(observed.directory), {code: 'ENOENT'});
    } finally {
      spawning.mock.restore(); receiving.mock.restore();
      if (observed !== undefined) restoreChild(observed.child);
      await app.service.shutdown();
    }
  });

  for (const failedSync of ['marker', 'backend-directory', 'session-directory'] as const) {
    test(`${failedSync} sync failure prevents creating any backend child`, async t => {
      const {f, catalog, data} = await backendFixture(t), sample = await open(join(f.root, 'sync-prototype'), 'wx', 0o600);
      const prototype: Pick<FileHandle, 'sync'> = Object.getPrototypeOf(sample); await sample.close();
      const sync = prototype.sync, failure = Object.assign(new Error('controlled pending sync failure'), {code: 'EIO'});
      let directories = 0, injected = false;
      const observe = t.mock.method(prototype, 'sync', async function(this: FileHandle) {
        const metadata = await this.stat();
        let marker = false;
        if (metadata.isFile()) {
          const buffer = Buffer.alloc(128);
          try {const read = await this.read(buffer, 0, buffer.length, 0); marker = buffer.subarray(0, read.bytesRead).includes(Buffer.from('"state":"pending"'));} catch {}
        } else if (metadata.isDirectory()) directories++;
        if (failedSync === 'marker' && marker || failedSync === 'backend-directory' && directories === 1
          || failedSync === 'session-directory' && directories === 2) {injected = true; throw failure;}
        await sync.call(this);
      });
      const spawning = t.mock.method(PipeProcess, 'spawn', (_spec: ProcessSpec) => {assert.fail('pending ownership must be durable before spawn');});
      try {
        await assert.rejects(PluginBackend.start(catalog, data), cause => cause instanceof PluginDataError && cause.code === 'plugin_backend_start_failed');
        assert.equal(injected, true); assert.equal(spawning.mock.callCount(), 0);
      } finally {observe.mock.restore(); spawning.mock.restore();}
    });
  }

  test('the running marker is not published until pending file and both directory entries are synced', async t => {
    const {f, catalog, data} = await backendFixture(t), sample = await open(join(f.root, 'sync-sequence'), 'wx', 0o600);
    const prototype: Pick<FileHandle, 'sync'> = Object.getPrototypeOf(sample); await sample.close();
    const originalSync = prototype.sync; let fileSynced = false, directoriesSynced = 0;
    const syncing = t.mock.method(prototype, 'sync', async function(this: FileHandle) {
      const metadata = await this.stat(); await originalSync.call(this);
      if (metadata.isDirectory()) directoriesSynced++;
      else {
        const bytes = Buffer.alloc(128);
        try {const read = await this.read(bytes, 0, bytes.length, 0); if (bytes.subarray(0, read.bytesRead).includes(Buffer.from('"state":"pending"'))) fileSynced = true;} catch {}
      }
    });
    const originalSpawn = PipeProcess.spawn; let observed: {readonly child: PipeProcess; readonly directory: string} | undefined;
    const spawning = t.mock.method(PipeProcess, 'spawn', (spec: ProcessSpec) => {
      assert.equal(fileSynced, true); assert.equal(directoriesSynced, 2);
      const tuple = originalSpawn(spec); observed = {child: tuple[0], directory: spec.directory}; return tuple;
    });
    let backend: PluginBackend | undefined;
    try {
      backend = await PluginBackend.start(catalog, data);
      assert.ok(observed);
      const marker: unknown = JSON.parse(await readFile(join(observed.directory, 'backend-owner.json'), 'utf8'));
      assert.deepEqual(marker, {formatVersion: 1, state: 'running', processGroupId: observed.child.processId()});
    } finally {syncing.mock.restore(); spawning.mock.restore(); await backend?.[Symbol.asyncDispose]();}
  });

  test('old directories without a marker retain their original abandoned collection behavior', async () => {
    const root = await realpath(os.tmpdir()), owner = await StagingSession.openIn(root);
    const legacy = await TemporaryDirectory.create(owner.path(), 'research-native-host-');
    await writeFile(join(legacy.path(), 'legacy-file'), 'legacy'); await owner[Symbol.asyncDispose]();
    const collector = await StagingSession.openIn(root);
    try {await assert.rejects(access(legacy.path()), {code: 'ENOENT'});} finally {await collector[Symbol.asyncDispose]();}
  });

  test('collector retains adjacent 64-bit inode identities that collapse as JavaScript numbers', async t => {
    const root = await realpath(os.tmpdir()), session = await StagingSession.openIn(root);
    const directory = await TemporaryDirectory.create(session.path(), BACKEND_DIRECTORY_PREFIX);
    const owner = await BackendStagingOwner.create(directory.path()); await owner.markClosed();
    const sample = await open(join(directory.path(), 'backend-owner.json'), 'r');
    const prototype: Pick<FileHandle, 'stat'> = Object.getPrototypeOf(sample); await sample.close();
    const original = prototype.stat; let calls = 0;
    const first = 9007199254740992n, second = first + 1n;
    assert.equal(Number(first), Number(second));
    function precise(this: FileHandle, options?: StatOptions & {bigint?: false}): Promise<Stats>;
    function precise(this: FileHandle, options: StatOptions & {bigint: true}): Promise<BigIntStats>;
    function precise(this: FileHandle, options?: StatOptions): Promise<Stats | BigIntStats>;
    async function precise(this: FileHandle, options?: StatOptions): Promise<Stats | BigIntStats> {
      assert.equal(options?.bigint, true);
      const metadata = await original.call(this, {bigint: true});
      assert.ok(metadata);
      assert.equal(typeof metadata.ino, 'bigint');
      metadata.ino = ++calls === 1 ? first : second;
      return metadata;
    }
    const observing = t.mock.method(prototype, 'stat', precise);
    try {assert.equal(await backendDirectoryMayBeInUse(directory.path()), true); assert.equal(calls, 2);}
    finally {observing.mock.restore();}
    assert.equal(await backendDirectoryMayBeInUse(directory.path()), false);
    await session[Symbol.asyncDispose]();
    const collector = await StagingSession.openIn(root);
    try {await assert.rejects(access(directory.path()), {code: 'ENOENT'});} finally {await collector[Symbol.asyncDispose]();}
  });

  for (const state of ['missing', 'pending', 'malformed'] as const) {
    test(`an abandoned new directory with ${state} ownership remains unknown`, async () => {
      const root = await realpath(os.tmpdir()), session = await StagingSession.openIn(root);
      const directory = await TemporaryDirectory.create(session.path(), BACKEND_DIRECTORY_PREFIX);
      if (state !== 'missing') {
        const owner = await BackendStagingOwner.create(directory.path()); await owner.detach();
        if (state === 'malformed') await writeFile(join(directory.path(), 'backend-owner.json'), '{"formatVersion":');
      }
      await session[Symbol.asyncDispose]();
      const collector = await StagingSession.openIn(root);
      try {await access(directory.path()); assert.equal(await backendDirectoryMayBeInUse(directory.path()), true);}
      finally {await collector[Symbol.asyncDispose]();}
    });
  }

  test('a stale marker pointing at another live controlled group is retained without sending a kill signal', async t => {
    const {f, catalog, data, heartbeat} = await backendFixture(t);
    const {backend, process: observed} = await captureBackend(t, () => PluginBackend.start(catalog, data));
    f.closers.push(async () => {await backend[Symbol.asyncDispose]();});
    await advancing(heartbeat);
    const root = await realpath(os.tmpdir()), session = await StagingSession.openIn(root);
    const directory = await TemporaryDirectory.create(session.path(), BACKEND_DIRECTORY_PREFIX);
    const stale = await BackendStagingOwner.create(directory.path()); await stale.markRunning(observed.child.processId()); await stale.detach();
    await session[Symbol.asyncDispose]();
    const kill = process.kill, signals: (string | number | undefined)[] = [];
    const probing = t.mock.method(process, 'kill', (pid: number, signal?: NodeJS.Signals | number) => {signals.push(signal); return kill(pid, signal);});
    try {
      const collector = await StagingSession.openIn(root);
      try {await access(directory.path()); await advancing(heartbeat); assert.equal(signals.every(signal => signal === 0), true);}
      finally {await collector[Symbol.asyncDispose]();}
    } finally {probing.mock.restore();}
    await backend[Symbol.asyncDispose](); assert.notEqual(observed.child.exit(), null);
    const deadCollector = await StagingSession.openIn(root);
    try {await assert.rejects(access(directory.path()), {code: 'ENOENT'});} finally {await deadCollector[Symbol.asyncDispose]();}
  });

  test('an abandoned session missing owner.lock with an empty backend directory is retained without throwing ENOTEMPTY', async () => {
    const root = await realpath(os.tmpdir()), session = await StagingSession.openIn(root);
    const directory = await TemporaryDirectory.create(session.path(), BACKEND_DIRECTORY_PREFIX);
    await session[Symbol.asyncDispose]();
    await unlink(join(session.path(), 'owner.lock'));
    const collector = await StagingSession.openIn(root);
    try {
      await access(directory.path());
      assert.equal(await backendDirectoryMayBeInUse(directory.path()), true);
    } finally {await collector[Symbol.asyncDispose]();}
  });

  test('an abandoned session missing owner.lock with a closed backend directory is cleanly collected', async () => {
    const root = await realpath(os.tmpdir()), session = await StagingSession.openIn(root);
    const directory = await TemporaryDirectory.create(session.path(), BACKEND_DIRECTORY_PREFIX);
    const owner = await BackendStagingOwner.create(directory.path());
    await owner.markClosed();
    await session[Symbol.asyncDispose]();
    await unlink(join(session.path(), 'owner.lock'));
    const collector = await StagingSession.openIn(root);
    try {
      await assert.rejects(access(directory.path()), {code: 'ENOENT'});
      await assert.rejects(access(session.path()), {code: 'ENOENT'});
    } finally {await collector[Symbol.asyncDispose]();}
  });

  test('an abandoned session missing owner.lock with a live backend group is retained without throwing or signalling', async t => {
    const {f, catalog, data, heartbeat} = await backendFixture(t);
    const {backend, process: observed} = await captureBackend(t, () => PluginBackend.start(catalog, data));
    f.closers.push(async () => {await backend[Symbol.asyncDispose]();});
    await advancing(heartbeat);
    const root = await realpath(os.tmpdir()), session = await StagingSession.openIn(root);
    const directory = await TemporaryDirectory.create(session.path(), BACKEND_DIRECTORY_PREFIX);
    const owner = await BackendStagingOwner.create(directory.path());
    await owner.markRunning(observed.child.processId());
    await owner.detach();
    await session[Symbol.asyncDispose]();
    await unlink(join(session.path(), 'owner.lock'));
    const kill = process.kill, signals: (string | number | undefined)[] = [];
    const probing = t.mock.method(process, 'kill', (pid: number, signal?: NodeJS.Signals | number) => {signals.push(signal); return kill(pid, signal);});
    try {
      const collector = await StagingSession.openIn(root);
      try {
        await access(directory.path());
        await advancing(heartbeat);
        assert.equal(signals.every(signal => signal === 0), true);
      } finally {await collector[Symbol.asyncDispose]();}
    } finally {probing.mock.restore();}
    await backend[Symbol.asyncDispose]();
    assert.notEqual(observed.child.exit(), null);
    const deadCollector = await StagingSession.openIn(root);
    try {
      await assert.rejects(access(directory.path()), {code: 'ENOENT'});
      await assert.rejects(access(session.path()), {code: 'ENOENT'});
    } finally {await deadCollector[Symbol.asyncDispose]();}
  });
}
