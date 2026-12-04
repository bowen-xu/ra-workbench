// A statement result travels to the plugin backend as one frame. One that does
// not fit is refused by its own code and the transaction is rolled back; the
// next operation of the same plugin starts a new backend instead of receiving
// the reply the previous backend was still waiting for.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {MAX_PLUGIN_BACKEND_FRAME_BYTES} from '@research-assistant/workbench-backend-sdk/plugin-backend';
import {code, fixture, json, sdk, start, writePackage, type Statement} from './plugin-data-fixture.mts';

const ID = 'sample-rows';
const STATEMENTS: Record<string, Statement> = {
  insert: ['write', 'insert into sample_rows__rows (id, body) values (?1, ?2)', [['text', false], ['text', false]], []],
  list: ['read', 'select id, body from sample_rows__rows order by id', [], [['text', false], ['text', false]]],
  count: ['read', 'select id from sample_rows__rows order by id', [], [['text', false]]],
};
const BACKEND = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
const text = value => ({kind: 'text', value});
await serveBackend({
  async put({payload, write}) {await write('insert', [text(payload.id), text(payload.body)]); return null;},
  async list({read}) {return (await read('list')).map(([id]) => id.value);},
  async count({read}) {return (await read('count')).length;},
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;

test('a statement result beyond one backend frame is refused by its own code, and the next operation starts a new backend', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, ID), ID, ['create table sample_rows__rows (id text primary key, body text not null);'], {
    backend: BACKEND, statements: STATEMENTS, operations: [['put', 'write'], ['list', 'read'], ['count', 'read']],
  });
  const app = await start(t, f, 15_000);

  // Rows whose text alone is beyond one frame.
  const body = 'x'.repeat(64 * 1024), rows = 300;
  assert.ok(rows * body.length > MAX_PLUGIN_BACKEND_FRAME_BYTES);
  for (let index = 0; index < rows; index += 1) {
    await app.store.query(db => db.run('insert into sample_rows__rows (id, body) values (?1, ?2)', [`row-${String(index).padStart(4, '0')}`, body]));
  }

  // The refused read leaves the rows unchanged and is refused the same way again.
  await assert.rejects(() => app.run('list', {}, undefined, ID), code('plugin_backend_frame_too_large', 'rolledBack'));
  await assert.rejects(() => app.run('list', {}, undefined, ID), code('plugin_backend_frame_too_large', 'rolledBack'));
  // A result that fits is answered by the backend started after the refusal.
  assert.equal(json(await app.run('count', {}, undefined, ID)), rows);
});
