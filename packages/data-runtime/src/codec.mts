import {createHash} from 'node:crypto';
import {DataRuntimeError, validIdentity} from './contracts.mts';
import type {Accepted, Projector} from './contracts.mts';

/** Rust serde_json's object-key ordering uses UTF-8 scalar order. */
export function canonicalJson(value: unknown, ancestors = new Set<object>()): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'number' && Number.isFinite(value)
    && (!Number.isInteger(value) || Number.isSafeInteger(value))) return JSON.stringify(value);
  if (typeof value === 'string' && wellFormed(value)) return JSON.stringify(value);
  if (typeof value !== 'object' || value === null || ancestors.has(value)) {
    throw new DataRuntimeError('data_codec_error', {phase: 'invalid_json_value'});
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return '[' + Array.from(value, item => canonicalJson(item, ancestors)).join(',') + ']';
    }
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
      throw new DataRuntimeError('data_codec_error', {phase: 'non_json_object'});
    }
    const keys = Object.keys(value).sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
    return '{' + keys.map(key => {
      if (!wellFormed(key)) throw new DataRuntimeError('data_codec_error', {phase: 'invalid_json_key'});
      return JSON.stringify(key) + ':' + canonicalJson(Reflect.get(value, key), ancestors);
    }).join(',') + '}';
  } finally {
    ancestors.delete(value);
  }
}

function wellFormed(value: string): boolean {
  return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value);
}

export function commandFingerprint(command: unknown): {bytes: Buffer; fingerprint: string} {
  const bytes = Buffer.from(canonicalJson(command));
  return {bytes, fingerprint: createHash('sha256').update(bytes).digest('hex')};
}

/** Candidate encoding makes every u64 position an exact decimal string. */
export function encodeRecord<Command, Result>(record: Accepted<Command, Result>): Buffer {
  return Buffer.from(canonicalJson({schemaVersion: 1, record: {
    ...record, position: record.position.toString(),
  }}));
}

export function decodeRecord<Command, Result>(
  payload: Buffer, position: bigint, epoch: string, maxCommandBytes: number,
  projector: Projector<Command, Result>,
): Accepted<Command, Result> {
  try {
    const envelope: unknown = JSON.parse(payload.toString('utf8'));
    if (!objectWithKeys(envelope, ['schemaVersion', 'record']) || envelope.schemaVersion !== 1) {
      throw new Error('record schema');
    }
    const stored = envelope.record;
    if (!objectWithKeys(stored, ['epoch', 'position', 'operationId', 'fingerprint', 'command', 'result'])
      || stored.epoch !== epoch || stored.position !== position.toString()
      || typeof stored.operationId !== 'string' || !validIdentity(stored.operationId)
      || typeof stored.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(stored.fingerprint)) {
      throw new Error('record identity');
    }
    const command = projector.decodeCommand(stored.command);
    const result = projector.decodeResult(stored.result);
    const encoded = commandFingerprint(command);
    if (projector.operationId(command) !== stored.operationId
      || encoded.bytes.length > maxCommandBytes || encoded.fingerprint !== stored.fingerprint) {
      throw new Error('command identity');
    }
    return {epoch, position, operationId: stored.operationId, fingerprint: stored.fingerprint, command, result};
  } catch (cause) {
    throw new DataRuntimeError('data_corrupt_record', {epoch, position, cause});
  }
}

function objectWithKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
