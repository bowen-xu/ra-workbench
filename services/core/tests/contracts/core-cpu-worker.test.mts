import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {threadId} from 'node:worker_threads';
import {fileURLToPath} from 'node:url';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {closeCpuWorkers} from '@research-assistant/node-runtime/cpu-worker';
import {AppStore} from '../../src/storage/app-store.mts';
import {confirmAppQuit, type QuitOwners, type QuitPlatform} from '../../src/app/desktop-lifecycle.mts';

type TaskInput = {readonly value: string; readonly milliseconds?: number};
type TaskOutput = {readonly value: string; readonly threadId: number};

async function fixture(t: TestContext): Promise<AppStore> {
  const temporary = fileURLToPath(new URL('../../../../.tmp/', import.meta.url));
  await mkdir(temporary, {recursive: true});
  const directory = await mkdtemp(`${temporary}core-cpu-worker-`);
  const sql = await sqlite3.open(':memory:');
  const store = await AppStore.forTest(sql, directory);
  t.after(async () => {
    await closeCpuWorkers();
    try {await sql.close();} finally {await rm(directory, {recursive: true, force: true});}
  });
  return store;
}

function task<Input>(exportName: string, input: Input): {readonly module: URL; readonly exportName: string; readonly input: Input} {
  const extension = import.meta.url.endsWith('.mjs') ? '.mjs' : '.mts';
  return {module: new URL(`./core-cpu-worker-task${extension}`, import.meta.url), exportName, input};
}

test('Core blockingCpu executes an explicit producer on a distinct worker', async t => {
  const store = await fixture(t);
  const result = await store.blockingCpu<TaskInput, TaskOutput>(task('identify', {value: 'core'}));
  assert.equal(result.value, 'core');
  assert.notEqual(result.threadId, threadId);
});

test('Core blockingCpu detaches cancellation but retains the started producer and its failure', async t => {
  const store = await fixture(t), controller = new AbortController();
  const pending = store.blockingCpu<TaskInput, TaskOutput>(task('delayed', {value: 'retained', milliseconds: 30}), controller.signal);
  controller.abort(new DOMException('cancelled observation', 'AbortError'));
  await assert.rejects(pending, error => error instanceof DOMException && error.name === 'AbortError');
  await assert.rejects(store.blockingCpu<{readonly message: string}, never>(task('fail', {message: 'synthetic Core CPU failure'})), error =>
    error instanceof Error && error.message === 'synthetic Core CPU failure');
});

test('confirmed Core quit drains a started CPU producer before releasing the data owner', async t => {
  const store = await fixture(t);
  let settled = false, exited = false, databaseClosed = false;
  const pending = store.blockingCpu<TaskInput, TaskOutput>(task('delayed', {value: 'shutdown', milliseconds: 35})).then(value => {
    settled = true;
    return value;
  });
  const shutdown = async (): Promise<void> => {};
  const owners = {
    sessions: {shutdown}, nativePreview: {shutdown}, literatureTrace: {shutdown}, browserConnector: {shutdown},
    store: {sharedAgentConnection: () => ({close: async () => {databaseClosed = true;}})},
  } as unknown as QuitOwners;
  const platform = {
    mainWindow: () => null,
    emit() {},
    prepareDatabaseShutdown: async () => {},
    report(message: string): void {throw new Error(message);},
    exit(code: number): void {assert.equal(code, 0); exited = true;},
  } as QuitPlatform;
  await confirmAppQuit(platform, owners);
  const result = await pending;
  assert.equal(result.value, 'shutdown');
  assert.equal(typeof result.threadId, 'number');
  assert.equal(settled, true);
  assert.equal(databaseClosed, true);
  assert.equal(exited, true);
});
