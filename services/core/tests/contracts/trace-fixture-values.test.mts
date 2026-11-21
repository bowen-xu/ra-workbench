import {templateSnapshotValue, sqlCount} from '../original/runtime-plugins/literature-trace/fixture-values.mts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {NativeConnection} from '../../src/storage/native-sqlite/connection.mts';
import {WorkerConnection} from '../../src/storage/native-sqlite/worker-connection.mts';
import {snapshotRows} from '../original/runtime-plugins/literature-trace/sqlite-original-snapshot.mts';
import {claimsSqlForTest, evidenceReadSqlForTest, matrixSqlForTest, derivedSqlForTest} from '../original/runtime-plugins/literature-trace/context-metadata-original/fixed-sql-test-sources.mts';

const libraryPath = process.platform === 'darwin' ? '/usr/lib/libsqlite3.dylib' : 'libsqlite3.so.0';
for (const [name, open] of [
  ['native', () => NativeConnection.open(':memory:', {libraryPath})],
  ['worker', () => WorkerConnection.open(':memory:', {libraryPath})],
] as const) test(`${name} original generation snapshots retain exact storage classes, bytes and row order`, async () => {
  await using db = await open();
  db.configure('integerMode', 'number');
  const statement = await db.prepare("select 9007199254740993 as duplicate, ?1 as duplicate, x'0001ff', null union all select 9007199254740992, 'next', x'', null");
  const read = async (text: string) => {await statement.reset(); return snapshotRows(statement, [text]);};
  try {
    const first = await read('\uFEFF中文 Ω');
    assert.equal(first.length, 2);
    assert.deepEqual(JSON.parse(first[0]!), [['Integer','9007199254740993'], ['Text','\uFEFF中文 Ω'], ['Blob','0001ff'], ['Null']]);
    assert.deepEqual(await read('\uFEFF中文 Ω'), first);
    assert.notDeepEqual(await read('中文 Ω'), first);
    assert.notEqual(first[0], first[1]);
    const classes = await db.prepare('select 1 union all select 1.0 union all select -0.0 union all select 0.0');
    try {const values = await snapshotRows(classes, []); assert.notEqual(values[0], values[1]); assert.notEqual(values[2], values[3]);}
    finally {await classes.finalize();}
    const invalid = await db.prepare("select cast(x'ff' as text)");
    try {await assert.rejects(snapshotRows(invalid, []), TypeError);} finally {await invalid.finalize();}
    assert.deepEqual(await read('\uFEFF中文 Ω'), first);
  } finally {await statement.finalize();}
});

test('original cfg-test resource constructors retain actual producers and delegated reads', () => {
  const four = ['claims\n', 'source', 'sources', 'links'] as const;
  const seven = ['claim\n', 'revision', 'update', 'insert', 'history', 'link-upsert', 'link-lookup'] as const;
  const reads = evidenceReadSqlForTest(four), claims = claimsSqlForTest(seven, reads);
  assert.equal(reads.get('claims'), 'claims'); assert.equal(claims.reads, reads); assert.equal(claims.get('claim'), 'claim');
  const matrix = matrixSqlForTest([...seven, ...seven]), derived = derivedSqlForTest(seven);
  assert.equal(matrix.get('ids'), 'claim'); assert.equal(derived.get('ids'), 'claim');
});

test('original fixture values encode public template identities and exact bounded SQL counts', () => {
  const value = {reference: {templateResourceId: 'synthetic-template', templateResourceRevision: 9223372036854775807n}, fields: [{id: 'question', title: '问题', question: 'What?', claimIds: [], color: null}]};
  assert.deepEqual(templateSnapshotValue(value), {templateResourceId: 'synthetic-template', templateResourceRevision: 9223372036854775807n, fields: [{id: 'question', title: '问题', question: 'What?', claimIds: []}]});
  assert.equal(templateSnapshotValue(null), null);
  assert.equal(sqlCount(7n), 7); assert.equal(sqlCount(7), 7);
  assert.equal(sqlCount(BigInt(Number.MAX_SAFE_INTEGER)), Number.MAX_SAFE_INTEGER);
  for (const invalid of [undefined, '7', 0.5, -1n, BigInt(Number.MAX_SAFE_INTEGER) + 1n]) assert.throws(() => sqlCount(invalid));
});
