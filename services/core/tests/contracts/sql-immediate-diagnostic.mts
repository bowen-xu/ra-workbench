import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {AuthorizeRollback, SqlImmediateDiagnostic, SqlImmediateDiagnosticSerde, SqlImmediateFailure} from '../../src/data-interface/sql-immediate/types.mts';

const operation = '10000000-0000-4000-8000-000000000001';
const epoch = '10000000-0000-4000-8000-000000000002';

test('rollback fingerprint retains original frozen field order and Rust whitespace rules', () => {
  const original = '{"kind":"agent.rollback_authority","version":1,"operation_id":"10000000-0000-4000-8000-000000000001","conversation_id":"10000000-0000-4000-8000-000000000002","binding":{"kind":"note","resourceId":"page"}}';
  const actual = new AuthorizeRollback(operation, epoch, {kind: 'note', resourceId: 'page'}).fingerprint();
  assert.deepEqual(actual, createHash('sha256').update(original).digest());
  assert.equal(new AuthorizeRollback(operation, epoch, {kind: 'note', resourceId: '\uFEFF'}).fingerprint().length, 32);
  assert.throws(() => new AuthorizeRollback(operation, epoch, {kind: 'note', resourceId: '\u0085'}).fingerprint());
});

test('original diagnostic keeps all nullable fields in declared camelCase order', () => {
  const detail = SqlImmediateDiagnostic.forOperation(operation, undefined, 'prepare', 'owner_unavailable');
  const expected = {operationId: operation, epoch: null, sqlFence: null, phase: 'prepare',
    sqliteCode: null, sqliteExtendedCode: null, safeCause: 'owner_unavailable'};
  assert.deepEqual(detail.toJSON(), expected);
  assert.equal(JSON.stringify(detail), JSON.stringify(expected));
  assert.equal(new TextDecoder().decode(SqlImmediateDiagnosticSerde.encode(detail)), JSON.stringify(expected));
  assert.equal('decode' in SqlImmediateDiagnosticSerde, false);
});

test('fence remains decimal text and SQLite extended code retains the original i32 wire', () => {
  for (const code of [-2147483648, 2147483647]) {
    const detail = SqlImmediateDiagnostic.forOperation(operation, {epoch, position: 18446744073709551615n}, 'commit', 'sql_failed');
    detail.sqliteCode = 'Unknown'; detail.sqliteExtendedCode = code;
    const bytes = SqlImmediateDiagnosticSerde.encode(detail), wire = new TextDecoder().decode(bytes);
    assert.equal(wire, JSON.stringify(detail));
    assert.ok(wire.includes('"sqlFence":"18446744073709551615"'));
    assert.ok(wire.includes('"sqliteExtendedCode":' + code + ','));
  }
  const detail = SqlImmediateDiagnostic.forOperation(operation, undefined, 'commit', 'sql_failed');
  for (const invalid of [-2147483649, 2147483648, 1.5, NaN]) {
    detail.sqliteExtendedCode = invalid;
    assert.throws(() => SqlImmediateDiagnosticSerde.encode(detail));
  }
});

test('failure serialization retains the same safe diagnostic without native message or bindings', () => {
  const detail = SqlImmediateDiagnostic.forOperation(operation, undefined, 'commit', 'sql_failed')
    .sqlite({code: 'SQLITE_CONSTRAINT', errno: 2067, message: 'private SQL', parameters: ['private binding']});
  const failure = new SqlImmediateFailure('Unknown', detail);
  assert.equal(failure.diagnostic(), detail);
  const wire = JSON.stringify(failure);
  assert.deepEqual(JSON.parse(wire), {code: 'DATA_SQL_COMMIT_UNKNOWN', reason: detail.toJSON()});
  assert.doesNotMatch(wire, /private SQL|private binding|parameters/u);
});
