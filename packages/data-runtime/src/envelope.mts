import {LogError} from './error.mts';
import type {LogHead, LogEntry} from './contracts.mts';
/** Original logical envelope contract. Physical Raft protobuf stays in the trusted migration tool. */
export const LOG_SCHEMA_VERSION = 1;
export const MAX_POSITION = 18446744073709551614n;
export interface LogEnvelope {readonly schemaVersion: number; readonly storeEpoch: string; readonly position: bigint; readonly payload: Uint8Array;}
export interface LogState {readonly schemaVersion: number; readonly storeEpoch: string; readonly acceptedPosition: bigint;
  readonly syncedPosition: bigint; readonly compactedPosition: bigint;}
export function decodeState(state: LogState): LogHead {
  if (state.schemaVersion !== LOG_SCHEMA_VERSION || !validEpoch(state.storeEpoch) || state.acceptedPosition < 0n || state.acceptedPosition > MAX_POSITION
    || state.syncedPosition < 0n || state.compactedPosition < 0n || state.syncedPosition > state.acceptedPosition || state.compactedPosition > state.acceptedPosition) throw new LogError('Corrupt', {reason: 'invalid or unsupported runtime state'});
  return {epoch: state.storeEpoch, position: state.acceptedPosition, synced: state.syncedPosition, compacted: state.compactedPosition};
}
export function validateEnvelope(entry: LogEnvelope, head: LogHead, position: bigint): LogEntry {
  if (entry.schemaVersion !== LOG_SCHEMA_VERSION || entry.position !== position || entry.storeEpoch !== head.epoch) throw new LogError('Corrupt', {reason: 'entry schema, position or epoch differs'});
  return {position, payload: Buffer.from(entry.payload)};
}
export function validEpoch(value: string): boolean {return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value) && value !== '00000000-0000-0000-0000-000000000000';}
/** Fixed-width decimal SQLite keys preserve the full original u64 range and order. */
export function positionKey(value: bigint): string {if (value < 0n || value > MAX_POSITION) throw new LogError('InvalidArgument', {reason: 'invalid global position'}); return value.toString().padStart(20,'0');}
export function decodePosition(value: unknown): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^\d{20}$/.test(value)) return BigInt(value);
  throw new LogError('Corrupt', {reason: 'invalid global position'});
}
