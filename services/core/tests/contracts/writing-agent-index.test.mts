import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {MAX_FILE_BYTES, type FileVersion} from '@research-assistant/agent-core/workspace';
import type {AgentFilePolicy} from '@research-assistant/workbench-backend-sdk/writing-file';
import type {DataAccess, DataField, DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {AcceptedDataResource} from '../../src/runtime-plugins/data.mts';
import {PreparedIndex, Resources} from '../../src/runtime-plugins/writing-projects/files/agent-index.mts';
import type {FileResources} from '../../src/runtime-plugins/writing-projects/files/resources.mts';
import type {ChangeResources} from '../../src/runtime-plugins/writing-projects/files/changes/resources.mts';
import {FileIndex, IndexFailure} from '../../src/agent/writing-workspace/index.mts';
import {isWritingContextError} from '../../src/agent/writing-context.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {PluginDataError, field, writeOnConnection} from '../../src/data-interface/plugin-resources.mts';
import type {Connection} from '../../src/storage/connection.mts';

const key = 'synthetic-package', manuscript = 'manuscript', path = 'main.tex';
const first: FileVersion = {sha256: 'a'.repeat(64), byte_size: 17n, executable: false};
const origin = {packageKey: key, instanceId: 'synthetic-instance', nativeRequestId: 'synthetic-native-request'};
type IndexPorts = {readonly exists: AcceptedDataResource; readonly matches: AcceptedDataResource;
  readonly files: Pick<FileResources, 'index' | 'touch'>; readonly changes: Pick<ChangeResources, 'delete'>};

async function resource(id: string, sql: string, access: DataAccess, parameters: readonly DataField[], columns: readonly DataField[]): Promise<AcceptedDataResource> {
  const bytes = Buffer.from(sql), manifest = {id: 'writing_projects'};
  const catalog = {async resource(packageKey: string, requested: string) {
    assert.equal(packageKey, key); return {bytes: requested === 'manifest.json' ? Buffer.from(JSON.stringify(manifest)) : bytes};
  }};
  const result: unknown = await Reflect.apply(AcceptedDataResource.load, AcceptedDataResource, [catalog, {packageKey: key, manifest}, 'writing_projects', 'data/fixture.sql',
    {id, version: 1, sha256: createHash('sha256').update(bytes).digest('hex'), access, parameters, columns}]);
  assert.ok(result instanceof AcceptedDataResource); return result;
}

function prepared(resources: IndexPorts, policy: AgentFilePolicy = {relativePath: path, fileKind: 'tex', editable: true}): PreparedIndex {
  const result: unknown = Reflect.construct(PreparedIndex, [resources, policy, origin, 'synthetic-operation']);
  assert.ok(result instanceof PreparedIndex); return result;
}

async function fixture(t: TestContext) {
  const db = await sqlite3.open(':memory:'); db.configure('integerMode', 'bigint');
  t.after(async () => {if (db.inTransaction) await db.exec('ROLLBACK'); await db.close();});
  await db.exec('create table files(manuscript text,path text,kind text,byte_size integer,sha256 text,primary key(manuscript,path)); create table projects(id text primary key,touched integer)');
  await db.run('insert into projects values(?1,0)', [manuscript]);
  const text = field('String'), integer = field('I64');
  const exists = await resource('fixture.exists', 'select exists(select 1 from files where manuscript=?1 and path=?2)', 'read', [text, text], [field('Bool')]);
  const matches = await resource('fixture.matches', 'select exists(select 1 from files where manuscript=?1 and path=?2 and sha256=?3 and byte_size=?4)', 'read', [text, text, text, integer], [field('Bool')]);
  const upsert = await resource('fixture.upsert', 'insert into files values(?1,?2,?3,?4,?5) on conflict(manuscript,path) do update set kind=excluded.kind,byte_size=excluded.byte_size,sha256=excluded.sha256', 'write', [text, text, text, integer, text], []);
  const touch = await resource('fixture.touch', 'update projects set touched=touched+1 where id=?1', 'write', [text], []);
  const remove = await resource('fixture.remove', 'delete from files where manuscript=?1 and path=?2', 'write', [text, text], []);
  const call = (value: AcceptedDataResource, arguments_: readonly DataValue[]) => ({id: value.grant().id, version: 1, arguments: arguments_});
  const files: IndexPorts['files'] = {
    async index(connection, id, relativePath, kind, size, hash) {
      assert.equal(typeof size, 'bigint');
      await writeOnConnection(connection, upsert, call(upsert, [{kind: 'text', value: id}, {kind: 'text', value: relativePath}, {kind: 'text', value: kind}, {kind: 'integer', value: size}, {kind: 'text', value: hash}]));
      await files.touch(connection, id);
    },
    touch(connection, id) {return writeOnConnection(connection, touch, call(touch, [{kind: 'text', value: id}]));},
  };
  const ports: IndexPorts = {exists, matches, files, changes: {delete(connection, id, relativePath) {
    return writeOnConnection(connection, remove, call(remove, [{kind: 'text', value: id}, {kind: 'text', value: relativePath}]));
  }}};
  const index = prepared(ports), routed = FileIndex.runtime(index);
  return {db, ports, index, routed};
}

const original = (kind: string) => (cause: unknown): boolean => cause instanceof IndexFailure && cause.kind === 'Original'
  && cause.original === kind && isWritingContextError(cause.original);
function source(cause: unknown): boolean {
  if (!(cause instanceof IndexFailure) || cause.kind !== 'Source' || !(cause.original instanceof NativeHostError)) return false;
  const error = cause.original;
  assert.equal(error.code, 'storage_error'); assert.equal(error.operationId, 'synthetic-operation');
  assert.equal(error.packageKey, key); assert.equal(error.instanceId, origin.instanceId); assert.equal(error.requestId, origin.nativeRequestId);
  assert.ok(error.dataError instanceof PluginDataError);
  assert.equal(JSON.stringify(error).includes('synthetic private detail'), false);
  return true;
}

test('index flags execute real admitted SQL and retain the original required boolean row policy', async t => {
  const f = await fixture(t), arguments_: readonly DataValue[] = [{kind: 'text', value: manuscript}, {kind: 'text', value: path}];
  assert.equal(await Resources.flag(f.db, f.ports.exists, arguments_), false);
  await f.db.run('insert into files values(?1,?2,?3,?4,?5)', [manuscript, path, 'tex', 17n, first.sha256]);
  assert.equal(await Resources.flag(f.db, f.ports.exists, arguments_), true);
  const empty = await resource('fixture.empty', 'select 1 where ?1 is null and ?2 is null', 'read', [field('String'), field('String')], [field('Bool')]);
  await assert.rejects(Resources.flag(f.db, empty, arguments_), cause => cause instanceof PluginDataError
    && cause.code === 'plugin_data_sql_failed' && cause.safeCause === 'query_returned_no_rows' && cause.resourceId === 'fixture.empty');
  const nonzero = await resource('fixture.nonzero', 'select 2 where ?1 is not null and ?2 is not null', 'read', [field('String'), field('String')], [field('Bool')]);
  assert.equal(await Resources.flag(f.db, nonzero, arguments_), true);
  const invalid = await resource('fixture.invalid', "select 'invalid boolean' where ?1 is not null and ?2 is not null", 'read', [field('String'), field('String')], [field('Bool')]);
  await assert.rejects(Resources.flag(f.db, invalid, arguments_), cause => cause instanceof PluginDataError && cause.resourceId === 'fixture.invalid');
});

test('path and editable policy rejection retain the original finite error without touching SQL', async t => {
  const f = await fixture(t);
  await assert.rejects(f.routed.checkUnregistered(f.db, manuscript, 'other.tex'), original('invalidInput'));
  const readonly = FileIndex.runtime(prepared(f.ports, {relativePath: path, fileKind: 'tex', editable: false}));
  await assert.rejects(readonly.checkUnregistered(f.db, manuscript, path), original('invalidInput'));
  const unsafe = FileIndex.runtime(prepared(f.ports, {relativePath: '../main.tex', fileKind: 'tex', editable: true}));
  await assert.rejects(unsafe.registerCreated(f.db, manuscript, '../main.tex', first), original('invalidInput'));
  assert.deepEqual(await f.db.get('select touched from projects'), {touched: 0n});
  assert.deepEqual(await f.db.all('select * from files'), []);
});

test('create uses the original byte_size bigint, exact file identity and existing conflict rule', async t => {
  const f = await fixture(t); await f.routed.registerCreated(f.db, manuscript, path, first);
  assert.deepEqual(await f.db.get('select * from files'), {manuscript, path, kind: 'tex', byte_size: first.byte_size, sha256: first.sha256});
  assert.deepEqual(await f.db.get('select touched from projects'), {touched: 1n});
  await assert.rejects(f.routed.registerCreated(f.db, manuscript, path, {...first, sha256: 'b'.repeat(64)}), original('conflict'));
  assert.deepEqual(await f.db.get('select touched from projects'), {touched: 1n});
});

test('create and update preserve distinct original limit failures and the inclusive 256 MiB boundary', async t => {
  const f = await fixture(t), limit = {...first, byte_size: MAX_FILE_BYTES};
  await assert.rejects(f.routed.registerCreated(f.db, manuscript, path, {...limit, byte_size: MAX_FILE_BYTES + 1n}), original('conflict'));
  await f.routed.registerCreated(f.db, manuscript, path, limit);
  await assert.rejects(f.routed.updateRegistered(f.db, manuscript, path, limit, {...limit, byte_size: MAX_FILE_BYTES + 1n}), original('budget'));
  assert.deepEqual(await f.db.get('select byte_size from files'), {byte_size: MAX_FILE_BYTES});
  assert.deepEqual(await f.db.get('select touched from projects'), {touched: 1n});
});

test('registered checks bind both hash and exact Int64 size beyond JavaScript safe integers', async t => {
  const f = await fixture(t), large = {...first, byte_size: 9007199254740993n};
  await f.db.run('insert into files values(?1,?2,?3,?4,?5)', [manuscript, path, 'tex', large.byte_size, large.sha256]);
  await f.routed.checkRegistered(f.db, manuscript, path, large);
  await assert.rejects(f.routed.checkRegistered(f.db, manuscript, path, {...large, byte_size: large.byte_size - 1n}), original('conflict'));
  await assert.rejects(f.routed.checkRegistered(f.db, manuscript, path, {...large, sha256: 'b'.repeat(64)}), original('conflict'));
});

test('update and delete keep the runtime router and touch only the original manuscript', async t => {
  const f = await fixture(t); await f.routed.registerCreated(f.db, manuscript, path, first);
  const next = {...first, sha256: 'b'.repeat(64), byte_size: 23n};
  await f.routed.updateRegistered(f.db, manuscript, path, first, next);
  assert.deepEqual(await f.db.get('select sha256,byte_size from files'), {sha256: next.sha256, byte_size: next.byte_size});
  await assert.rejects(f.routed.updateRegistered(f.db, manuscript, path, first, null), original('conflict'));
  await f.routed.updateRegistered(f.db, manuscript, path, next, null);
  assert.deepEqual(await f.db.all('select * from files'), []);
  assert.deepEqual(await f.db.get('select touched from projects'), {touched: 3n});
});

test('actual query failure retains the source error, operation and native request identities', async t => {
  const f = await fixture(t); await f.db.exec('drop table files');
  await assert.rejects(f.routed.checkUnregistered(f.db, manuscript, path), source);
});

test('delete followed by a real SQL failure leaves rollback with the original transaction owner', async t => {
  const f = await fixture(t); await f.routed.registerCreated(f.db, manuscript, path, first);
  await f.db.exec("create trigger deny_touch before update on projects begin select raise(abort,'synthetic private detail'); end");
  await f.db.exec('BEGIN');
  await assert.rejects(f.routed.updateRegistered(f.db, manuscript, path, first, null), source);
  assert.equal(f.db.inTransaction, true); assert.deepEqual(await f.db.all('select * from files'), []);
  await f.db.exec('ROLLBACK');
  assert.deepEqual(await f.db.get('select sha256,byte_size from files'), {sha256: first.sha256, byte_size: first.byte_size});
  assert.deepEqual(await f.db.get('select touched from projects'), {touched: 1n});
});
