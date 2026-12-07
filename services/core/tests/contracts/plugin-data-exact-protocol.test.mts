import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {fixture, MIGRATIONS, sdk, start, writePackage} from './plugin-data-fixture.mts';

const protocolSdk = import.meta.resolve('@research-assistant/workbench-backend-sdk/plugin-backend');
const jsonWire = import.meta.resolve('@research-assistant/workbench-backend-sdk/json-wire');
const backend = `#!/usr/bin/env node
import {serveBackend, BackendFailure} from ${JSON.stringify(protocolSdk)};
import {decodeJsonValue, encodeJsonValue} from ${JSON.stringify(jsonWire)};
const text = value => ({kind: 'text', value});
await serveBackend({
  async save({payload, write}) {
    await write('put', [text(payload.id), text(new TextDecoder().decode(encodeJsonValue(payload.value)))]);
    if (payload.fail) throw new BackendFailure('sample_rejected', 'rollback', {value: payload.value});
    return payload.value;
  },
  async load({payload, read}) {
    const row = (await read('get', [text(payload.id)]))[0];
    return row ? decodeJsonValue(new TextEncoder().encode(row[0].value)) : null;
  },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)}, {protocolVersion: 2});
`;
const reader = (version: 1 | 2) => `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(version === 2 ? protocolSdk : sdk)};
await serveBackend({
  async forward({payload, callParticipant}) {
    return callParticipant('core.plugin-operations', 'invokeRead', {capability: 'sample.exact', operation: 'load', payload});
  },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)}${version === 2 ? ', {protocolVersion: 2}' : ''});
`;

test('protocol 2 keeps exact JSON across a real backend, SQLite, rollback and receipt replay', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, 'exact'), 'sample-exact', [
    'create table sample_exact__values (id text primary key, value text not null);',
  ], {backend, backendProtocolVersion: 2, capability: 'sample.exact', statements: {
    put: ['write', 'insert into sample_exact__values (id,value) values (?1,?2)', [['text', false], ['text', false]], []],
    get: ['read', 'select value from sample_exact__values where id = ?1', [['text', false]], [['text', false]]],
  }, operations: [['save', 'write'], ['load', 'read']]});
  await writePackage(join(f.packages, 'legacy'), 'sample-notes', MIGRATIONS);
  for (const version of [1, 2] as const) await writePackage(join(f.packages, `reader-${version}`), `sample-reader-${version}`, [], {
    backend: reader(version), backendProtocolVersion: version, capability: `sample.reader-${version}`,
    participants: ['core.plugin-operations'], statements: {}, operations: [['forward', 'read']],
  });
  const app = await start(t, f);
  assert.deepEqual(await app.run('put_note', {id: 'legacy', body: 'v1', expectedRevision: 0n}, 'old-receipt'), {id: 'legacy', revision: 1});
  const value = {large: 9007199254740993n, max: 18446744073709551615n, minusZero: -0, real: 1.5, nested: [1n, -1n]};
  const payload = {id: 'one', value};
  const run = (operation: string, input: JsonValue, requestId?: string) =>
    app.run(operation, input, requestId, 'sample-exact', 'sample.exact');
  assert.deepEqual(await run('save', payload, 'receipt-one'), value);
  assert.deepEqual(await run('save', payload, 'receipt-one'), value);
  assert.deepEqual(await run('load', {id: 'one'}), value);
  assert.deepEqual(await app.run('forward', {id: 'one'}, undefined, 'sample-reader-2', 'sample.reader-2'), value);
  await assert.rejects(app.run('forward', {id: 'one'}, undefined, 'sample-reader-1', 'sample.reader-1'),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'plugin_backend_value_unsafe');
  await run('save', {id: 'zero', value: {zero: -0}}, 'receipt-zero');
  await assert.rejects(app.run('forward', {id: 'zero'}, undefined, 'sample-reader-1', 'sample.reader-1'),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'plugin_backend_value_unsafe');
  await assert.rejects(app.run('save', {id: 'two', value, fail: true}, 'receipt-fail', 'sample-exact', 'sample.exact'),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'sample_rejected');
  assert.equal(await run('load', {id: 'two'}), null);
  await app.close();
  const reopened = await start(t, f);
  assert.deepEqual(await reopened.run('load', {id: 'one'}, undefined, 'sample-exact', 'sample.exact'), value);
  assert.deepEqual(await reopened.run('save', payload, 'receipt-one', 'sample-exact', 'sample.exact'), value);
});
