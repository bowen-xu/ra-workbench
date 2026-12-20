import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lstat} from 'node:fs/promises';
import {join} from 'node:path';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {code, fixture, json, sdk, sha, start, writePackage} from './plugin-data-fixture.mts';

/** A plugin that publishes a read-only capability for other plugins. */
const PROVIDER = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
const text = value => ({kind: 'text', value});
await serveBackend({
  async put_item({payload, write}) {await write('item_insert', [text(payload.id), text(payload.label)]); return null;},
  async list_items({read}) {return (await read('item_list')).map(([id, label]) => ({id: id.value, label: label.value}));},
  async read_label({payload, read}) {return (await read('item_get', [text(payload.id)]))[0]?.[0]?.value ?? null;},
  async peek_reader({read}) {await read('peek_reader'); return null;},
  async call_back({callParticipant}) {
    return callParticipant('core.plugin-operations', 'invokeRead', {capability: 'sample.storage', operation: 'cross_probe', payload: {}});
  },
  async long_process({callParticipant}) {
    return callParticipant('core.process', 'run', {program: 'node', args: ['-e', 'setTimeout(() => {}, 2500)'], scope: 'provider', offline: true});
  },
  async slow_read() {await new Promise(resolve => setTimeout(resolve, 2500)); return 'late';},
  async crash() {process.exit(3);},
  async json_each_read({payload, read}) {
    try {return {labels: (await read('json_each_labels', [text(payload.ids)])).map(([label]) => label.value)};}
    catch (cause) {return {denied: cause.code};}
  },
  async pragma_read({read}) {
    try {await read('pragma_columns'); return {denied: null};}
    catch (cause) {return {denied: cause.code};}
  },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;
const PROVIDER_STATEMENTS = {
  item_insert: ['write', 'insert into sample_provider__items (id, label) values (?1, ?2)', [['text', false], ['text', false]], []],
  item_list: ['read', 'select id, label from sample_provider__items order by id', [], [['text', false], ['text', false]]],
  item_get: ['read', 'select label from sample_provider__items where id = ?1', [['text', false]], [['text', false]]],
  peek_reader: ['read', 'select id from sample_notes__notes', [], [['text', false]]],
  json_each_labels: ['read', 'select i.label from sample_provider__items i join json_each(?1) j on j.value = i.id order by i.label', [['text', false]], [['text', false]]],
  pragma_columns: ['read', "select name from pragma_table_info('sample_provider__items')", [], [['text', false]]],
} as const;
const PROVIDER_OPERATIONS = [['put_item', 'write'], ['list_items', 'read'], ['read_label', 'read'], ['peek_reader', 'read'],
  ['call_back', 'read'], ['long_process', 'read'], ['slow_read', 'read'], ['crash', 'write'], ['json_each_read', 'read'], ['pragma_read', 'read']] as const;

/** A plugin that consumes the provider only through declared read operations. */
const READER = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
const text = value => ({kind: 'text', value});
const nested = (callParticipant, operation, payload = {}) =>
  callParticipant('core.plugin-operations', 'invokeRead', {capability: 'sample.provider', operation, payload});
await serveBackend({
  async cross_read({payload, callParticipant}) {return nested(callParticipant, 'read_label', {id: payload.id});},
  async cross_list({callParticipant}) {return nested(callParticipant, 'list_items');},
  async cross_probe({callParticipant}) {
    const probe = async (capability, operation) =>
      (await callParticipant('core.plugin-operations', 'probeRead', {capability, operation})).available;
    return {
      provider: await probe('sample.provider', 'read_label'),
      write: await probe('sample.provider', 'put_item'),
      missing: await probe('sample.provider', 'missing_op'),
      own: await probe('sample.storage', 'cross_probe'),
    };
  },
  async cross_self({callParticipant}) {
    return callParticipant('core.plugin-operations', 'invokeRead', {capability: 'sample.storage', operation: 'cross_probe', payload: {}});
  },
  async cross_write({callParticipant}) {return nested(callParticipant, 'put_item', {id: 'x', label: 'y'});},
  async cross_chain({callParticipant}) {return nested(callParticipant, 'call_back');},
  async cross_direct({read}) {await read('peek_provider'); return null;},
  async provider_denied({callParticipant}) {return nested(callParticipant, 'peek_reader');},
  async provider_crashed({callParticipant}) {return nested(callParticipant, 'crash');},
  async own_rows({read}) {return (await read('own_list')).map(([id]) => id.value);},
  async cross_after({payload, write, read, callParticipant}) {
    await write('own_insert', [text(payload.id), text('body')]);
    const label = await nested(callParticipant, payload.refuse ? 'peek_reader' : 'read_label', {id: payload.itemId});
    return {label, own: (await read('own_list')).map(([id]) => id.value)};
  },
  async cross_busy({callParticipant}) {
    // Hold the caller's transaction while another operation queues on the provider.
    await callParticipant('core.process', 'run', {program: 'node', args: ['-e', 'setTimeout(() => {}, 400)'], scope: 'reader', offline: true});
    return nested(callParticipant, 'read_label', {id: 'i-1'});
  },
  async cross_slow({callParticipant}) {return nested(callParticipant, 'slow_read');},
  async cross_stat({payload, callParticipant}) {
    await callParticipant('core.workspace-files', 'writeText', {scope: payload.scope, relativePath: 'a.txt', content: payload.content});
    return callParticipant('core.workspace-files', 'stat', {
      scope: payload.scope, relativePath: 'a.txt', ...(payload.identity ? {identity: true, withHash: true} : {}),
    });
  },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;
const READER_STATEMENTS = {
  own_list: ['read', 'select id from sample_notes__notes order by id', [], [['text', false]]],
  own_insert: ['write', 'insert into sample_notes__notes (id, body, revision) values (?1, ?2, 1)', [['text', false], ['text', false]], []],
  peek_provider: ['read', 'select id from sample_provider__items', [], [['text', false]]],
} as const;
const READER_OPERATIONS = [
  ['cross_read', 'read'], ['cross_list', 'read'], ['cross_probe', 'read'], ['cross_self', 'read'], ['cross_write', 'read'],
  ['cross_chain', 'read'], ['cross_direct', 'read'], ['provider_denied', 'read'], ['provider_crashed', 'read'], ['own_rows', 'read'],
  ['cross_after', 'write'], ['cross_stat', 'write'], ['cross_busy', 'read'], ['cross_slow', 'read'],
] as const;

async function writePair(f: {readonly packages: string}): Promise<void> {
  await writePackage(join(f.packages, 'sample-provider'), 'sample-provider', [
    'create table sample_provider__items (id text primary key, label text not null);',
  ], {capability: 'sample.provider', participants: ['core.plugin-operations', 'core.process'], backend: PROVIDER, statements: PROVIDER_STATEMENTS, operations: PROVIDER_OPERATIONS});
  await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', [
    'create table sample_notes__notes (id text primary key, body text not null, revision integer not null check (revision >= 1));',
  ], {participants: ['core.plugin-operations', 'core.workspace-files', 'core.process'], backend: READER, statements: READER_STATEMENTS, operations: READER_OPERATIONS});
}

type App = Awaited<ReturnType<typeof start>>;
const providerRun = (app: App, operation: string, payload: JsonValue = {}, requestId?: string) =>
  app.run(operation, payload, requestId, 'sample-provider', 'sample.provider');

test('a plugin reads another plugin only through its declared read operation, on the same transaction', async t => {
  const f = await fixture(t);
  await writePair(f);
  const app = await start(t, f, 15_000);

  // 1. The provider's own write, then nested reads from the reader's operations.
  await providerRun(app, 'put_item', {id: 'i-1', label: 'first'}, 'provider-1');
  assert.deepEqual(json(await providerRun(app, 'list_items')), [{id: 'i-1', label: 'first'}]);
  assert.equal(json(await app.run('cross_read', {id: 'i-1'})), 'first');
  assert.equal(json(await app.run('cross_read', {id: 'missing'})), null);
  assert.deepEqual(json(await app.run('cross_list')), [{id: 'i-1', label: 'first'}]);

  // 2. Probing reports read operations only and never the probing plugin itself.
  assert.deepEqual(json(await app.run('cross_probe')), {provider: true, write: false, missing: false, own: false});

  // 3. Boundaries: own operations, write operations, direct tables and the provider's view of the caller.
  await assert.rejects(() => app.run('cross_self'), code('capability_unavailable'));
  await assert.rejects(() => app.run('cross_write'), code('capability_unavailable'));
  await assert.rejects(() => app.run('cross_direct'), code('plugin_data_denied'));
  await assert.rejects(() => app.run('provider_denied'), code('plugin_data_denied'));
  assert.equal(json(await providerRun(app, 'read_label', {id: 'i-1'})), 'first');

  // 3b. Built-in JSON table-valued functions read their bound text only; pragma functions stay closed.
  assert.deepEqual(json(await providerRun(app, 'json_each_read', {ids: '["i-1","other"]'})), {labels: ['first']});
  assert.deepEqual(json(await providerRun(app, 'pragma_read')), {denied: 'plugin_data_denied'});

  // 4. A provider that calls back into the chain is refused instead of waiting forever.
  await assert.rejects(() => app.run('cross_chain'), code('capability_unavailable'));

  // 5. The caller's authorizer is restored after a nested read, inside one write transaction.
  const after = json(await app.run('cross_after', {id: 'n-1', itemId: 'i-1'}, 'reader-1'));
  assert.deepEqual(after, {label: 'first', own: ['n-1']});

  // 6. An unclean provider exit fails the caller and does not poison a later nested read.
  await assert.rejects(() => app.run('provider_crashed'));
  assert.equal(json(await app.run('cross_read', {id: 'i-1'})), 'first');
  assert.equal(json(await providerRun(app, 'read_label', {id: 'i-1'})), 'first');

  // 7. Workspace stat returns exact identity fields and a content hash only on request.
  const full = json(await app.run('cross_stat', {scope: 'stat-scope', content: 'identity body', identity: true}, 'stat-1'));
  const actual = await lstat(join(app.store.pluginWorkspacesDirectory(), 'sample-notes', 'stat-scope', 'a.txt'), {bigint: true});
  assert.equal(full.exists, true);
  assert.equal(full.kind, 'file');
  assert.equal(full.byteSize, 13);
  assert.equal(full.sha256, sha('identity body'));
  assert.equal(full.dev, actual.dev.toString());
  assert.equal(full.ino, actual.ino.toString());
  assert.equal(full.len, actual.size.toString());
  assert.equal(full.mtime, (actual.mtimeNs / 1_000_000_000n).toString());
  assert.equal(full.mtimeNsec, (actual.mtimeNs % 1_000_000_000n).toString());
  assert.equal(full.ctime, (actual.ctimeNs / 1_000_000_000n).toString());
  assert.equal(full.ctimeNsec, (actual.ctimeNs % 1_000_000_000n).toString());
  const plain = json(await app.run('cross_stat', {scope: 'stat-scope', content: 'identity body', identity: false}, 'stat-2'));
  assert.deepEqual(Object.keys(plain).sort(), ['byteSize', 'exists', 'kind', 'modifiedAt']);
});

test('a refused nested read rolls back the caller write and receipt through cold retry', async t => {
  const f = await fixture(t);
  await writePair(f);
  const app = await start(t, f, 15_000);
  await providerRun(app, 'put_item', {id: 'item', label: 'provider value'}, 'provider-before-rollback');
  const requestId = 'nested-rollback';
  const payload = {id: 'caller-note', itemId: 'item'};
  const receiptCount = (owner: App) => owner.store.query(async db =>
    (await db.get<{count: number}>(
      'select count(*) as count from plugin_operation_receipts where plugin_id = ?1 and request_id = ?2',
      'sample-notes', requestId))?.count);

  await assert.rejects(() => app.run('cross_after', {...payload, refuse: true}, requestId),
    code('plugin_data_denied', 'rolledBack'));
  assert.deepEqual(json(await app.run('own_rows')), []);
  assert.equal(await receiptCount(app), 0);
  assert.equal(json(await providerRun(app, 'read_label', {id: 'item'})), 'provider value');
  await app.close();

  const reopened = await start(t, f, 15_000);
  assert.deepEqual(json(await reopened.run('own_rows')), []);
  assert.equal(await receiptCount(reopened), 0);
  const expected = {label: 'provider value', own: ['caller-note']};
  assert.deepEqual(json(await reopened.run('cross_after', payload, requestId)), expected);
  assert.equal(await receiptCount(reopened), 1);
  await reopened.close();

  const replayed = await start(t, f, 15_000);
  assert.deepEqual(json(await replayed.run('cross_after', payload, requestId)), expected);
  assert.deepEqual(json(await replayed.run('own_rows')), ['caller-note']);
  assert.equal(await receiptCount(replayed), 1);
});

test('a provider queued behind the caller completes the nested read without AB-BA deadlocking', async t => {
  const f = await fixture(t);
  await writePair(f);
  const app = await start(t, f, 1_200);
  await providerRun(app, 'put_item', {id: 'i-1', label: 'ready'}, 'provider-seeded');
  // The caller holds the only connection. A provider operation that starts meanwhile
  // must wait on the connection before acquiring the provider's slot, so a nested read
  // from the caller succeeds immediately instead of deadlocking until deadline.
  const started = Date.now();
  const reader = app.run('cross_busy');
  await new Promise(resolve => setTimeout(resolve, 150));
  const queued = providerRun(app, 'long_process');
  assert.equal(json(await reader), 'ready');
  assert.ok(Date.now() - started < 1_200, 'nested read must complete without waiting for the nested deadline');
  // The queued provider operation proceeds once the caller has released the connection.
  assert.equal(json(await queued).timedOut, false);
  assert.equal(json(await app.run('cross_read', {id: 'i-1'})), 'ready');
});

test('a genuinely slow nested read still bounds wait at its deadline without poisoning later calls', async t => {
  const f = await fixture(t);
  await writePair(f);
  const app = await start(t, f, 800);
  await providerRun(app, 'put_item', {id: 'i-1', label: 'still-ok'}, 'provider-seeded');
  const started = Date.now();
  await assert.rejects(() => app.run('cross_slow'), code('plugin_backend_timeout'));
  assert.ok(Date.now() - started < 2_500, 'slow nested read must stop at its deadline');
  assert.equal(json(await app.run('cross_read', {id: 'i-1'})), 'still-ok');
});
