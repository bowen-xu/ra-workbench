import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DaemonStatusSerde, LeaseGrantedSerde, RegistryRecordSerde} from './protocol.mts';
import type {RegistryRecord} from './protocol.mts';

const maximum = 18446744073709551615n;
function registry(): RegistryRecord {
  return {schemaVersion: 1, protocolVersion: 2, serviceInstanceId: 'synthetic-instance', state: 'ready',
    httpBaseUrl: 'http://127.0.0.1:5001', websocketUrl: 'ws://127.0.0.1:5001/local-service/v1/lease',
    pid: 1, startedAt: '0', wrapperVersion: '2', doclingServeVersion: '2.45.7',
    heartbeatIntervalMs: maximum - 1n, leaseTimeoutMs: maximum, idleShutdownMs: maximum,
    modelIdentity: null, precision: null};
}

test('original registry u64 fields round-trip through the full unsigned range', () => {
  const original = registry(), bytes = RegistryRecordSerde.encode(original);
  assert.ok(Buffer.from(bytes).toString('utf8').includes('18446744073709551615'));
  assert.deepEqual(RegistryRecordSerde.decode(bytes), original);
});

test('original typed registry rejects duplicate fields, float integer syntax and invalid UTF-8', () => {
  const original = Buffer.from(RegistryRecordSerde.encode(registry())).toString('utf8');
  assert.throws(() => RegistryRecordSerde.decode(Buffer.from(original.replace('"schemaVersion":1', '"schemaVersion":1,"schemaVersion":1'))));
  assert.throws(() => RegistryRecordSerde.decode(Buffer.from(original.replace('"schemaVersion":1', '"schemaVersion":1.0'))));
  const invalid = Buffer.from(original.replace('synthetic-instance', '\u0001'));
  invalid[invalid.indexOf(1)] = 0xff;
  assert.throws(() => RegistryRecordSerde.decode(invalid));
});

test('original observability defaults stay typed without converting u64 lease intervals to numbers', () => {
  const status = DaemonStatusSerde.decode(Buffer.from('{"schemaVersion":1,"protocolVersion":2,"serviceInstanceId":"i","state":"ready"}'));
  assert.equal(status.serviceRevision, 0); assert.equal(status.activeClientCount, null);
  const lease = LeaseGrantedSerde.decode(Buffer.from('{"type":"lease","leaseId":"l","serviceInstanceId":"i","heartbeatIntervalMs":9007199254740993,"leaseTimeoutMs":18446744073709551615}'));
  assert.equal(lease.heartbeatIntervalMs, 9007199254740993n); assert.equal(lease.leaseTimeoutMs, maximum);
  assert.equal(lease.activeClientCount, 1); assert.equal(lease.activeRequestCount, null);
});
