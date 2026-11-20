import type {JsonErrorDiagnostic} from '@research-assistant/workbench-backend-sdk/json-wire';
import {record} from './electron-protocol.mts';

export type EncodedCommandResult = {readonly kind: 'json' | 'bytes'; readonly bytes: Uint8Array};
export interface CommandRuntimeFailure {
  readonly code: string;
  readonly message: string;
  readonly phase: 'arguments' | 'execute' | 'result' | 'error';
  readonly causeCode?: string;
  readonly diagnostic?: JsonErrorDiagnostic;
}
export type CommandReply = {readonly requestId: string; readonly command: string} & (
  {readonly ok: true; readonly result: EncodedCommandResult}
  | {readonly ok: false; readonly error: {readonly kind: 'declared'; readonly bytes: Uint8Array}
      | {readonly kind: 'runtime'; readonly failure: CommandRuntimeFailure}}
);
function invalid(): never {throw Object.assign(new Error('CORE_COMMAND_REPLY_INVALID'), {code: 'CORE_COMMAND_REPLY_INVALID'});}
function diagnostic(value: unknown): JsonErrorDiagnostic {
  if (!record(value) || typeof value.category !== 'string' || !['io', 'syntax', 'data', 'eof'].includes(value.category)
    || typeof value.line !== 'number' || !Number.isSafeInteger(value.line) || value.line < 0
    || typeof value.column !== 'number' || !Number.isSafeInteger(value.column) || value.column < 0) return invalid();
  return {category: value.category as JsonErrorDiagnostic['category'], line: value.line, column: value.column};
}
/** Main validates correlation and finite wire values before settling its pending request.
 * JSON bytes are not parsed/stringified here; precise domain numbers stay in Core's wire.
 */
export function decodeCommandReply(value: unknown, requestId: string, command: string): CommandReply {
  if (!record(value) || value.requestId !== requestId || value.command !== command) return invalid();
  const identity = {requestId, command};
  if (value.ok === true) {
    const result = value.result;
    if (!record(result) || (result.kind !== 'json' && result.kind !== 'bytes') || !(result.bytes instanceof Uint8Array)) return invalid();
    return {...identity, ok: true, result: {kind: result.kind, bytes: new Uint8Array(result.bytes)}};
  }
  if (value.ok !== false || !record(value.error)) return invalid();
  const error = value.error;
  if (error.kind === 'declared' && error.bytes instanceof Uint8Array) return {...identity, ok: false, error: {kind: 'declared', bytes: new Uint8Array(error.bytes)}};
  if (error.kind !== 'runtime' || !record(error.failure)) return invalid();
  const failure = error.failure;
  if (typeof failure.code !== 'string' || typeof failure.message !== 'string'
    || (failure.phase !== 'arguments' && failure.phase !== 'execute' && failure.phase !== 'result' && failure.phase !== 'error')
    || failure.causeCode !== undefined && typeof failure.causeCode !== 'string') return invalid();
  return {...identity, ok: false, error: {kind: 'runtime', failure: {
    code: failure.code, message: failure.message, phase: failure.phase,
    ...(failure.causeCode === undefined ? {} : {causeCode: failure.causeCode}),
    ...(failure.diagnostic === undefined ? {} : {diagnostic: diagnostic(failure.diagnostic)}),
  }}};
}
