// Run with node --experimental-transform-types --test.
import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmAppQuit, type QuitOwners, type QuitPlatform } from '../../src/app/desktop-lifecycle.mts';
import { PluginBackgroundWork } from '../../src/plugin-data/background-work.mts';
import { StorageError } from '../../src/storage/error.mts';

test('confirmAppQuit bounds hung non-database shutdown stages and still safely closes the database', async () => {
  const reports: string[] = [];
  let exitedWith: number | null = null;
  let dbClosed = false;

  const platform: QuitPlatform = {
    emit() {},
    mainWindow: () => null,
    exit(code) { exitedWith = code; },
    report(message) { reports.push(message); },
  };
  const owners: QuitOwners = {
    sessions: {
      shutdown: () => new Promise<void>(() => { /* intentionally hung */ }),
    },
    pluginData: {
      shutdown: () => new Promise<void>(() => { /* intentionally hung */ }),
    },
    browserConnector: {
      shutdown: async () => {},
    },
    store: {
      sharedAgentConnection: () => ({
        close: async () => { dbClosed = true; },
      }) as unknown as ReturnType<QuitOwners['store']['sharedAgentConnection']>,
    },
  };

  await confirmAppQuit(platform, owners, { stageTimeoutMs: 25 });
  assert.equal(dbClosed, true);
  assert.equal(exitedWith, 0);
  assert.ok(reports.some(msg => msg.includes('sessions.shutdown')));
  assert.ok(reports.some(msg => msg.includes('pluginData.shutdown')));
});

test('confirmAppQuit preserves explicit database close failure without forcing exit', async () => {
  let exitedWith: number | null = null;
  const platform: QuitPlatform = {
    emit() {},
    mainWindow: () => null,
    exit(code) { exitedWith = code; },
    report() {},
  };
  const owners: QuitOwners = {
    sessions: { shutdown: async () => {} },
    browserConnector: { shutdown: async () => {} },
    store: {
      sharedAgentConnection: () => ({
        close: async () => { throw new StorageError('Database', 'TEST_DB_CLOSE_FAILED'); },
      }) as unknown as ReturnType<QuitOwners['store']['sharedAgentConnection']>,
    },
  };

  await assert.rejects(
    () => confirmAppQuit(platform, owners, { stageTimeoutMs: 50 }),
    (error: unknown) => typeof error === 'string' && error.includes('TEST_DB_CLOSE_FAILED'),
  );
  assert.equal(exitedWith, null);
});

test('PluginBackgroundWork.shutdown aborts in-flight work and completes within timeout even if a task hangs', async () => {
  const work = new PluginBackgroundWork({} as never);
  const running = (work as unknown as {
    running: Map<string, { task: { promise: Promise<unknown> } }>;
    shutdownAbort: AbortController;
  });
  running.running.set('hung-task', {
    task: { promise: new Promise(() => { /* intentionally hung */ }) },
  });

  const startedAt = Date.now();
  await work.shutdown(30);
  const elapsed = Date.now() - startedAt;

  assert.equal(running.shutdownAbort.signal.aborted, true);
  assert.ok(elapsed < 1000, `expected bounded shutdown, took ${elapsed}ms`);
});
