import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {canonicalJson, commandFingerprint, decodeRecord, encodeRecord} from '../../packages/data-runtime/src/codec.mts';
import {CodecCounters} from '../../packages/data-runtime/src/codec-counters.mts';
import {DataRuntimeError} from '../../packages/data-runtime/src/contracts.mts';
import {projector, type Command, type ResultValue} from './data-runtime-original-fixture.mts';
import type {Accepted, Projector} from '../../packages/data-runtime/src/contracts.mts';

const epoch = '11111111-1111-4111-8111-111111111111';
const operation = '22222222-2222-4222-8222-222222222222';
const allocated = '33333333-3333-4333-8333-333333333333';
const invalidJson = (cause: unknown): boolean => cause instanceof Error && 'code' in cause && cause.code === 'InvalidJson';

function record(): Accepted<Command, ResultValue> {
  const command: Command = {operation, expected_revision: 0n, expected_external: 0n, delta: 9007199254740993n, padding: '汉字\n'};
  const canonical = `{"delta":9007199254740993,"expected_external":0,"expected_revision":0,"operation":"${operation}","padding":"汉字\\n"}`;
  const fingerprint = createHash('sha256').update(canonical).digest('hex');
  assert.deepEqual(commandFingerprint(command), {bytes: Buffer.from(canonical), fingerprint});
  return {epoch, position: 1n, operationId: operation, fingerprint, command,
    result: {revision: 1n, total: 9007199254740993n, allocated_id: allocated}};
}

test('canonical wire retains exact integers, floating kinds and recursive UTF-8 key order', () => {
  const value: unknown = {'2': 2n, '10': 10n, z: {zero: -0, f: 1, limit: 18446744073709551615n}, '🙂': true, '\uffff': '汉字\n'};
  assert.equal(canonicalJson(value), '{"10":10,"2":2,"z":{"f":1.0,"limit":18446744073709551615,"zero":-0.0},"￿":"汉字\\n","🙂":true}');
});

test('stored envelope retains original field order and original projector replay', () => {
  const value = record(), source = projector(epoch), counters = new CodecCounters();
  const fingerprint = [...Buffer.from(value.fingerprint, 'hex')].join(',');
  const expected = `{"schema_version":1,"record":{"epoch":"${epoch}","position":1,"operation_id":"${operation}","fingerprint":[${fingerprint}],"command":{"operation":"${operation}","expected_revision":0,"expected_external":0,"delta":9007199254740993,"padding":"汉字\\n"},"result":{"revision":1,"total":9007199254740993,"allocated_id":"${allocated}"}}}`;
  for (const adapter of [undefined, source]) {
    const bytes = encodeRecord(value, counters, adapter);
    assert.deepEqual(bytes, Buffer.from(expected));
    assert.deepEqual(decodeRecord(bytes, 1n, epoch, 32 * 1024 * 1024, source), value);
  }
});

test('typed structs, string-key maps and null-prototype dictionaries retain their values', () => {
  class Struct {readonly second = 2n; readonly first = 1n;}
  const dictionary: Record<string, unknown> = Object.fromEntries([['__proto__', {safe: true}], ['constructor', 'own'], ['toString', 'value']]);
  const nullDictionary: Record<string, unknown> = Object.assign(Object.create(null), {x: 3n});
  const shared = {child: 4n};
  const wire: unknown = {struct: new Struct(), map: new Map([['z', 1n], ['a', 2n]]), dictionary, nullDictionary, shared: [shared, shared]};
  assert.equal(canonicalJson(wire), '{"dictionary":{"__proto__":{"safe":true},"constructor":"own","toString":"value"},"map":{"a":2,"z":1},"nullDictionary":{"x":3},"shared":[{"child":4},{"child":4}],"struct":{"first":1,"second":2}}');
  assert.equal(Object.getPrototypeOf(dictionary), Object.prototype);
  assert.equal(Object.hasOwn(dictionary, '__proto__'), true);
  assert.equal(Object.getPrototypeOf(nullDictionary), null);
  assert.deepEqual(shared, {child: 4n});
});

test('unsupported wire values fail with the original command encode classification', () => {
  const cycle: Record<string, unknown> = {}; cycle.self = cycle;
  const cyclicMap = new Map<string, unknown>(); cyclicMap.set('self', cyclicMap);
  const invalid: unknown[] = [undefined, Symbol('value'), () => 1, NaN, Infinity, '\ud800', new Date(0), new Set([1n]), new Uint8Array([1]), Array(1), {nested: undefined}, {nested: [cycle]}, cyclicMap, new Map([[1n, 'non-string key']])];
  for (const value of invalid) {
    assert.throws(() => canonicalJson(value), cause => cause instanceof DataRuntimeError && cause.code === 'data_codec_error' && cause.message.includes('command_encode') && invalidJson(cause.cause));
  }
});

test('record encode failure retains position and does not count a successful record', () => {
  const value = record(), counters = new CodecCounters();
  const source: Projector<Command, ResultValue> = projector(epoch);
  source.resultValue = () => ({bad: undefined});
  assert.throws(() => encodeRecord(value, counters, source), cause => cause instanceof DataRuntimeError && cause.code === 'data_codec_error' && cause.position === '1' && cause.message.includes('record_encode') && invalidJson(cause.cause));
  assert.equal(counters.snapshot().recordEncodes, 0n);
});

test('an own field getter is observed once while building the JSON value tree', () => {
  let reads = 0;
  const value: unknown = {get observed() {reads++; return {exact: 9007199254740993n};}};
  assert.equal(canonicalJson(value), '{"observed":{"exact":9007199254740993}}');
  assert.equal(reads, 1);
});

test('stored map values retain insertion order for numeric string keys', () => {
  const base = record(), command = new Map([['10', 10n], ['2', 2n], ['1', 1n]]);
  const bytes = encodeRecord({...base, command, result: [command]});
  assert.ok(bytes.toString().endsWith('"command":{"10":10,"2":2,"1":1},"result":[{"10":10,"2":2,"1":1}]}}'));
  assert.equal(canonicalJson(command), '{"1":1,"10":10,"2":2}');
});
