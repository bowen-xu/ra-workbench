import assert from 'node:assert/strict';
import {access, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {fixture, sdk, start, writePackage} from './plugin-data-fixture.mts';

const backend = (startup: string) => `#!/usr/bin/env node
import {access, writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {serveBackend} from ${JSON.stringify(sdk)};
const text = value => ({kind:'text',value});
await writeFile(${JSON.stringify(startup)},'started');
await serveBackend({
 async hold({payload,write}) {
   await write('insert',[text(payload.id)]); await writeFile(payload.entered,'ready');
   for (;;) {try {await access(payload.release); break;} catch {await delay(10);}}
   return {id:payload.id};
 },
 async put({payload,write}) {await write('insert',[text(payload.id)]); return {id:payload.id};},
}, {input:process.stdin, write:bytes=>process.stdout.write(bytes)});
`;
async function awaitFile(file: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  for (;;) {try {await access(file); return;} catch {if (Date.now() >= deadline) throw new Error('backend did not reach barrier'); await delay(10);}}
}

test('cancelled waiting operation never starts, consumes no receipt, and leaves active write intact', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', ['create table sample_notes__items (id text primary key);'], {
    backend: backend(join(f.root, 'backend-started')), statements: {insert: ['write', 'insert into sample_notes__items(id) values (?1)', [['text', false]], []]},
    operations: [['hold', 'write'], ['put', 'write']],
  });
  const app = await start(t, f);
  const key = app.packages[0]!.packageKey, entered = join(f.root, 'entered'), release = join(f.root, 'release');
  const request = (operation: string, payload: Readonly<Record<string, string>>, requestId: string, signal?: AbortSignal) =>
    app.service.run({packageKey: key, capability: 'sample.storage', operation, payload, requestId, ...(signal === undefined ? {} : {signal})});
  const active = request('hold', {id: 'active', entered, release}, 'active');
  let queued: Promise<unknown> | undefined, follower: Promise<unknown> | undefined;
  try {
    await awaitFile(entered);
    const abort = new AbortController(); let settled = false;
    queued = request('put', {id: 'queued'}, 'queued', abort.signal).then(value => ({value}), error => ({error})).finally(() => {settled = true;});
    follower = request('put', {id: 'follower'}, 'follower');
    abort.abort();
    await Promise.race([queued, delay(2_000)]);
    assert.equal(settled, true, 'a cancelled queued operation must settle while the active operation is still running');
    const result = await queued as {error?: {code?: string; outcome?: string}};
    assert.equal(result.error?.code, 'plugin_backend_cancelled');
    assert.equal(result.error?.outcome, 'notStarted');
  } finally {await writeFile(release, 'release'); await Promise.allSettled([active, ...(queued === undefined ? [] : [queued]), ...(follower === undefined ? [] : [follower])]);}
  assert.deepEqual(await active, {id: 'active'});
  assert.deepEqual(await request('hold', {id: 'active', entered, release}, 'active'), {id: 'active'});
  const rows = await app.store.query(db => db.all('select id from sample_notes__items order by id'));
  assert.deepEqual(rows, [{id: 'active'}, {id: 'follower'}]);
  const receipt = await app.store.query(db => db.get("select request_id from plugin_operation_receipts where plugin_id='sample-notes' and request_id='queued'"));
  assert.equal(receipt, undefined);
  assert.deepEqual(await request('put', {id: 'queued'}, 'queued'), {id: 'queued'});
  assert.deepEqual(await request('put', {id: 'queued'}, 'queued'), {id: 'queued'});
});


test('pre-cancelled request does not start a backend and does not use its request ID', async t => {
  const f = await fixture(t), marker = join(f.root, 'backend-started');
  await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', ['create table sample_notes__items (id text primary key);'], {
    backend: backend(marker), statements: {insert: ['write', 'insert into sample_notes__items(id) values (?1)', [['text', false]], []]},
    operations: [['hold', 'write'], ['put', 'write']],
  });
  const app = await start(t, f), key = app.packages[0]!.packageKey, abort = new AbortController(); abort.abort();
  const input = {packageKey: key, capability: 'sample.storage', operation: 'put', payload: {id: 'later'}, requestId: 'pre-cancelled'};
  await assert.rejects(app.service.run({...input, signal: abort.signal}), {code: 'plugin_backend_cancelled', outcome: 'notStarted'});
  await assert.rejects(access(marker), {code: 'ENOENT'});
  assert.deepEqual(await app.store.query(db => db.all('select id from sample_notes__items')), []);
  assert.deepEqual(await app.service.run(input), {id: 'later'});
  await access(marker);
});

test('cancelling an operation after it starts keeps the existing rollback and restart behavior', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', ['create table sample_notes__items (id text primary key);'], {
    backend: backend(join(f.root, 'backend-started')), statements: {insert: ['write', 'insert into sample_notes__items(id) values (?1)', [['text', false]], []]},
    operations: [['hold', 'write'], ['put', 'write']],
  });
  const app = await start(t, f), key = app.packages[0]!.packageKey, abort = new AbortController();
  const entered = join(f.root, 'entered'), release = join(f.root, 'release');
  const active = app.service.run({packageKey: key, capability: 'sample.storage', operation: 'hold', payload: {id: 'active', entered, release}, requestId: 'active', signal: abort.signal});
  try {
    await awaitFile(entered); abort.abort();
    await assert.rejects(active, {code: 'plugin_backend_cancelled', outcome: 'rolledBack'});
    assert.deepEqual(await app.store.query(db => db.all('select id from sample_notes__items')), []);
    assert.deepEqual(await app.service.run({packageKey: key, capability: 'sample.storage', operation: 'put', payload: {id: 'after'}, requestId: 'active'}), {id: 'after'});
  } finally {await writeFile(release, 'release'); await Promise.allSettled([active]);}
});
