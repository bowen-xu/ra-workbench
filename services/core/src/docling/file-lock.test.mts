import {test} from 'node:test';
import type {TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {fork, execFile} from 'node:child_process';
import {once, getEventListeners} from 'node:events';
import {mkdir, mkdtemp, open, rm} from 'node:fs/promises';
import type {FileHandle} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {FileLock, wouldBlock} from './file-lock.mts';
import {flockErrno, syscallError, lockInWorker, lockDescriptor, acquireOwnedFileLock, drainFileLocks} from '../runtime/file-lock.mts';

const posix = process.platform === 'darwin' || process.platform === 'linux';
const options = {skip: !posix, timeout: 15000};
async function fixture(t: TestContext): Promise<string> {
  const base = fileURLToPath(new URL('../../../../.tmp/docling-file-lock/', import.meta.url));
  await mkdir(base, {recursive: true}); const directory = await mkdtemp(join(base, 'case-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  return join(directory, 'lock');
}
function portCount(): number { return process.getActiveResourcesInfo().filter(name => name === 'MessagePort').length; }
async function child(t: TestContext, path: string, mode: 'exclusive' | 'shared') {
  const extension = import.meta.url.endsWith('.mts') ? '.mts' : '.mjs';
  const worker = fork(new URL(`./file-lock/tests/process${extension}`, import.meta.url), [path, mode], {stdio: ['ignore', 'pipe', 'pipe', 'ipc']});
  let stderr = ''; worker.stderr?.on('data', chunk => { stderr += String(chunk); });
  const exited = new Promise<number | null>(resolve => worker.once('exit', code => resolve(code)));
  const starting = once(worker, 'message');
  t.after(async () => {if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL'); await exited;});
  assert.deepEqual((await starting)[0], {stage: 'starting'}, stderr);
  return {worker, exited, acquired: once(worker, 'message'), stderr: () => stderr};
}

test('original shared locks overlap and exclusive try-lock reports actual contention', options, async t => {
  const path = await fixture(t), first = await FileLock.acquire(path, 'shared'), second = await FileLock.acquire(path, 'shared');
  try {
    await assert.rejects(FileLock.acquire(path, 'exclusive', true), cause => wouldBlock(cause));
  } finally { await first.close(); await second.close(); }
  const exclusive = await FileLock.acquire(path, 'exclusive', true); await exclusive.close();
  const retained = await open(path); await retained.close(); // Releasing a lock never deletes its inode.
});

test('blocking cross-process acquisition waits while the Node event loop remains live', options, async t => {
  const path = await fixture(t), held = await FileLock.acquire(path, 'exclusive');
  t.after(() => held.close());
  const next = await child(t, path, 'shared'); let acquired = false;
  const ready = next.acquired.then(message => { acquired = true; return message; });
  await delay(100); assert.equal(acquired, false);
  await held.close(); assert.deepEqual((await ready)[0], {stage: 'acquired'}, next.stderr());
  const released = once(next.worker, 'message'); next.worker.send('release');
  assert.deepEqual((await released)[0], {stage: 'released'}); assert.equal(await next.exited, 0);
});

test('kernel releases a child process exclusive lock after process death', options, async t => {
  const path = await fixture(t), holder = await child(t, path, 'exclusive');
  assert.deepEqual((await holder.acquired)[0], {stage: 'acquired'}, holder.stderr());
  await assert.rejects(FileLock.acquire(path, 'shared', true), cause => wouldBlock(cause));
  holder.worker.kill('SIGKILL'); await holder.exited;
  const released = await FileLock.acquire(path, 'exclusive', true); await released.close();
});

test('unrelated descriptor close leaves a held inode lock intact', options, async t => {
  const path = await fixture(t), lock = await FileLock.acquire(path, 'exclusive');
  try {
    const unrelated = await open(path, 'a+'); await unrelated.close();
    await assert.rejects(FileLock.acquire(path, 'exclusive', true), cause => wouldBlock(cause));
  } finally { await lock.close(); }
});

test('shared runtime explicit unlock releases the lock while retaining its original descriptor', options, async t => {
  const path = await fixture(t), owner = await open(path, 'a+');
  try {
    await lockDescriptor(owner.fd, 'exclusive');
    await assert.rejects(FileLock.acquire(path, 'shared', true), cause => wouldBlock(cause));
    await lockDescriptor(owner.fd, 'unlock');
    const next = await FileLock.acquire(path, 'exclusive', true); await next.close();
    assert.equal((await owner.stat()).isFile(), true);
  } finally { await owner.close(); }
});

test('try-lock and joined blocking worker preserve native EBADF instead of main-thread errno', options, async () => {
  const direct = syscallError(flockErrno(-1, 'exclusive', true)); assert.equal(direct.code, 'EBADF');
  const ports = portCount(), joined = syscallError(await lockInWorker(-1, 'exclusive'));
  assert.equal(joined.code, 'EBADF'); assert.equal(joined.errno, direct.errno); assert.equal(joined.syscall, 'flock');
  assert.equal(wouldBlock(joined), false); assert.equal(portCount(), ports);
});

test('cancelled caller returns promptly while the same owner retains and later closes its descriptor exactly once', options, async t => {
  const path = await fixture(t), held = await FileLock.acquire(path, 'exclusive');
  t.after(async () => {await held.close(); await drainFileLocks();});
  const file = await open(path, 'a+'), descriptor = file.fd, close = file.close.bind(file); let closes = 0;
  file.close = async () => {closes++; await close();}; // Observe the real FileHandle, retaining its actual close syscall.
  const reader = new AbortController(), ports = portCount(); let settled = false;
  const pending = acquireOwnedFileLock(Promise.resolve(file), 'exclusive', false, reader.signal).finally(() => {settled = true;});
  const rejected = assert.rejects(pending, {name: 'AbortError'});
  const deadline = Date.now() + 5000;
  while (portCount() <= ports && Date.now() < deadline) await delay(5);
  assert.ok(portCount() > ports, 'native wait owns an active worker');
  reader.abort(); await rejected; assert.equal(settled, true);
  assert.equal(file.fd, descriptor); assert.equal(closes, 0);
  assert.ok(portCount() > ports); assert.equal(getEventListeners(reader.signal, 'abort').length, 0);
  let drained = false; const drain = drainFileLocks().then(() => {drained = true;});
  await delay(30); assert.equal(drained, false);
  await held.close(); await drain;
  assert.equal(portCount(), ports); assert.equal(file.fd, -1); assert.equal(closes, 1);
  const replacements: FileHandle[] = []; t.after(async () => {await Promise.all(replacements.map(file => file.close()));});
  for (let index = 0; index < 32; index++) {
    const replacement = await open(`${path}.reuse-${index}`, 'a+'); replacements.push(replacement);
    if (replacement.fd === descriptor) break;
  }
  const reused = replacements.find(file => file.fd === descriptor); assert.ok(reused, 'the disposed descriptor is actually reused');
  await delay(30); assert.equal((await reused.stat()).isFile(), true); assert.equal(closes, 1);
  const retry = await FileLock.acquire(path, 'exclusive', true); await retry.close();
});

test('Docling FileLock cancellation forwards prompt abandonment and leaves shared drain with its original owner', options, async t => {
  const path = await fixture(t), held = await FileLock.acquire(path, 'exclusive');
  t.after(async () => {await held.close(); await drainFileLocks();});
  const reader = new AbortController(), ports = portCount();
  const rejected = assert.rejects(FileLock.acquire(path, 'exclusive', false, reader.signal), {name: 'AbortError'});
  const deadline = Date.now() + 5000;
  while (portCount() <= ports && Date.now() < deadline) await delay(5);
  assert.ok(portCount() > ports); reader.abort(); await rejected;
  assert.ok(portCount() > ports); await held.close(); await drainFileLocks();
  assert.equal(portCount(), ports);
  const retry = await FileLock.acquire(path, 'exclusive', true); await retry.close();
});

test('pre-cancelled acquisition starts no worker and missing parent keeps its real open error', options, async t => {
  const path = await fixture(t), reader = new AbortController(), ports = portCount(); reader.abort();
  await assert.rejects(FileLock.acquire(path, 'exclusive', false, reader.signal), {name: 'AbortError'});
  assert.equal(portCount(), ports);
  await assert.rejects(FileLock.acquire(join(path, 'missing'), 'exclusive'), {code: 'ENOENT'});
});

test('eval caller input-type flag does not change the owned worker file entry', options, async t => {
  const path = await fixture(t), extension = import.meta.url.endsWith('.mts') ? '.mts' : '.mjs';
  const entry = new URL(`./file-lock${extension}`, import.meta.url).href;
  const source = `const {FileLock}=await import(${JSON.stringify(entry)});const lock=await FileLock.acquire(${JSON.stringify(path)},'exclusive');await lock.close();`;
  await promisify(execFile)(process.execPath, ['--experimental-transform-types', '--input-type=module', '--eval', source], {timeout: 5000});
});
