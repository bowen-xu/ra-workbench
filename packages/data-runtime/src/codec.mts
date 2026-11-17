import {createHash} from 'node:crypto';
import {decodeJsonValue, encodeCanonicalJsonValue, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {DataRuntimeError, validIdentity} from './contracts.mts';
import {MAX_POSITION} from './envelope.mts';
import type {Accepted, Projector} from './contracts.mts';
import type {CodecCounters} from './codec-counters.mts';
/** Original command_bytes: convert the typed value, recursively sort UTF-8 keys, encode once. */
export function canonicalJson(value: unknown): string {
  try {return Buffer.from(encodeCanonicalJsonValue(value)).toString('utf8');}
  catch (cause) {throw new DataRuntimeError('data_codec_error', {phase: 'command_encode', cause});}
}
export function commandFingerprint(command: unknown, counters?: CodecCounters): {bytes: Buffer; fingerprint: string} {
  const bytes = Buffer.from(canonicalJson(command));
  counters?.commandEncoded(bytes.length); counters?.fingerprint(bytes.length);
  return {bytes, fingerprint: createHash('sha256').update(bytes).digest('hex')};
}
export function commandValue<Command, Result>(projector: Projector<Command, Result>, command: Command): unknown {
  return projector.commandValue ? projector.commandValue(command) : command;
}
export function resultValue<Command, Result>(projector: Projector<Command, Result>, result: Result): unknown {
  return projector.resultValue ? projector.resultValue(result) : result;
}
/** Original Stored<Accepted<C,R>> struct field order, names, integer and [u8;32] wire. */
export function encodeRecord<Command, Result>(record: Accepted<Command, Result>, counters?: CodecCounters,
  projector?: Projector<Command, Result>): Buffer {
  try {
    const bytes = Buffer.from(encodeJsonValue({schema_version: 1n, record: {
      epoch: record.epoch, position: record.position, operation_id: record.operationId,
      fingerprint: [...Buffer.from(record.fingerprint,'hex')].map(BigInt),
      command: projector ? commandValue(projector, record.command) : record.command,
      result: projector ? resultValue(projector, record.result) : record.result}}));
    counters?.recordEncoded(bytes.length); return bytes;
  } catch (cause) {throw new DataRuntimeError('data_codec_error', {position: record.position, phase: 'record_encode', cause});}
}
export function decodeRecord<Command, Result>(payload: Buffer, position: bigint, epoch: string, maxCommandBytes: number,
  projector: Projector<Command, Result>, counters?: CodecCounters): Accepted<Command, Result> {
  try {
    const envelope = decodeJsonValue(payload); let stored: Record<string, unknown>; let operationId: string; let fingerprint: string;
    if (objectWithKeys(envelope, ['schema_version','record']) && envelope.schema_version === 1n) {
      if (!objectWithKeys(envelope.record, ['epoch','position','operation_id','fingerprint','command','result'])) throw new Error('record_decode');
      stored = envelope.record;
      if (stored.epoch !== epoch) throw new Error('epoch_mismatch');
      if (stored.position !== position || position < 1n || position > MAX_POSITION || typeof stored.operation_id !== 'string'
        || !validIdentity(stored.operation_id) || !Array.isArray(stored.fingerprint) || stored.fingerprint.length !== 32
        || stored.fingerprint.some(byte => typeof byte !== 'bigint' || byte < 0n || byte > 255n)) throw new Error('record_identity');
      operationId = stored.operation_id; fingerprint = Buffer.from(stored.fingerprint.map(Number)).toString('hex');
    } else {
      // Explicit read compatibility for the pre-production stage-two WAL probe.
      // Legacy Raft bytes are handled only by its trusted source tool, not here.
      if (!objectWithKeys(envelope, ['schemaVersion','record']) || envelope.schemaVersion !== 1n
        || !objectWithKeys(envelope.record, ['epoch','position','operationId','fingerprint','command','result'])) throw new Error('unknown_schema_version');
      stored = envelope.record;
      if (stored.epoch !== epoch || stored.position !== position.toString() || typeof stored.operationId !== 'string' || !validIdentity(stored.operationId)
        || typeof stored.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(stored.fingerprint)) throw new Error('record_identity');
      operationId = stored.operationId; fingerprint = stored.fingerprint;
    }
    const command = projector.decodeCommand(stored.command); const result = projector.decodeResult(stored.result);
    if (projector.operationId(command) !== operationId) throw new Error('record_identity');
    const encoded = commandFingerprint(commandValue(projector, command), counters);
    if (encoded.bytes.length > maxCommandBytes) throw new Error('command_budget');
    if (encoded.fingerprint !== fingerprint) throw new Error('command_fingerprint');
    counters?.recordDecoded(payload.length); return {epoch, position, operationId, fingerprint, command, result};
  } catch (cause) {throw new DataRuntimeError('data_corrupt_record', {epoch, position,
    phase: cause instanceof Error && ['record_decode','epoch_mismatch','record_identity','unknown_schema_version','command_budget','command_fingerprint'].includes(cause.message) ? cause.message : 'record_decode', cause});}
}
function objectWithKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
