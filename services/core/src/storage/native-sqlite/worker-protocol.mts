import type {IntegerMode, HookKind} from './types.mts';
import {NativeSqliteError} from './types.mts';
import type {SqlFunctionOptions} from '../sql-functions.mts';
import {sqlObservations, type SqlObservation} from '../sql-authorizer.mts';
import {pluginDataPolicy, type PluginDataPolicy} from '../plugin-data-policy.mts';
import {sqlInputDiagnostic, type SqlInputDiagnostic} from '../sql-input-error.mts';
import {sqlErrorMessages, sqlTriggerMessage} from '../sql-error-messages.mts';
import {statementCounter} from './statement-status.mts';

export type Command =
  | {readonly op: 'streamTextColumn'; readonly token: number; readonly descriptor: number; readonly signal: SharedArrayBuffer; readonly maxBytes?: number}
  | {readonly op: 'statementStatus'; readonly token: number; readonly counter: number; readonly reset: boolean}
  | {readonly op: 'exec'; readonly sql: string}
  | {readonly op: 'prepare'; readonly sql: string; readonly integerMode?: IntegerMode}
  | {readonly op: 'get' | 'all' | 'run'; readonly sql: string; readonly values: readonly unknown[]}
  | {readonly op: 'statement'; readonly token: number; readonly action: 'bind' | 'get' | 'getTyped' | 'all' | 'run' | 'reset' | 'finalize'; readonly values: readonly unknown[]; readonly array: boolean}
  | {readonly op: 'function'; readonly key: number; readonly name: string; readonly arity: number; readonly options: SqlFunctionOptions; readonly callbackTimeoutMs?: number}
  | {readonly op: 'authorizer'; readonly key: number | null; readonly callbackTimeoutMs: number}
  | {readonly op: 'hook'; readonly hook: HookKind; readonly key: number | null; readonly callbackTimeoutMs: number}
  | {readonly op: 'configure'; readonly option: 'integerMode'; readonly value: IntegerMode}
  | {readonly op: 'configure'; readonly option: 'busyTimeout'; readonly value: number}
  | {readonly op: 'observe'; readonly rules: readonly SqlObservation[] | null}
  | {readonly op: 'pluginPolicy'; readonly policy: PluginDataPolicy | null}
  | {readonly op: 'errorMessages'; readonly messages: readonly string[]}
  | {readonly op: 'backup'; readonly filename: string; readonly filenameIsDestination?: boolean}
  | {readonly op: 'backupStep'; readonly token: number; readonly pages: number}
  | {readonly op: 'backupFinish'; readonly token: number}
  | {readonly op: 'close'};

export function record(value: unknown): value is Record<string, unknown> {return typeof value === 'object' && value !== null;}
export function number(value: unknown): number {if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new TypeError('SQLITE_WORKER_INTEGER_INVALID'); return value;}
export function callbackTimeout(value: unknown): number {
  const timeout=number(value);
  if(timeout===0||timeout>2147483647)throw new RangeError('SQLITE_WORKER_CALLBACK_TIMEOUT_INVALID');
  return timeout;
}
function text(value: unknown): string {if (typeof value !== 'string') throw new TypeError('SQLITE_WORKER_TEXT_INVALID'); return value;}
function values(value: unknown): readonly unknown[] {if (!Array.isArray(value)) throw new TypeError('SQLITE_WORKER_VALUES_INVALID'); return value;}
export function mode(value: unknown): IntegerMode {if (value !== 'number' && value !== 'bigint' && value !== 'mixed') throw new TypeError('SQLITE_WORKER_INTEGER_MODE_INVALID'); return value;}
export function options(value: unknown): SqlFunctionOptions {
  if (!record(value)) throw new TypeError('SQLITE_WORKER_FUNCTION_OPTIONS_INVALID');
  const result: {deterministic?: boolean; innocuous?: boolean; directOnly?: boolean; varargs?: boolean} = {};
  for (const key of ['deterministic', 'innocuous', 'directOnly', 'varargs'] as const) {
    const option = value[key];
    if (option !== undefined) {if (typeof option !== 'boolean') throw new TypeError('SQLITE_WORKER_FUNCTION_OPTIONS_INVALID'); result[key] = option;}
  }
  return result;
}
export function command(value: unknown): Command {
  if (!record(value)) throw new TypeError('SQLITE_WORKER_COMMAND_INVALID');
  switch (value.op) {
    case 'streamTextColumn': {
      if (!(value.signal instanceof SharedArrayBuffer) || value.signal.byteLength !== 4) throw new TypeError('SQLITE_COLUMN_STREAM_SIGNAL_INVALID');
      return {op: 'streamTextColumn', token: number(value.token), descriptor: number(value.descriptor), signal: value.signal,
        ...(value.maxBytes === undefined ? {} : {maxBytes: number(value.maxBytes)})};
    }
    case 'statementStatus': {
      if (typeof value.reset !== 'boolean') throw new TypeError('SQLITE_STATEMENT_RESET_INVALID');
      return {op: 'statementStatus', token: number(value.token), counter: statementCounter(value.counter), reset: value.reset};
    }
    case 'exec': return {op: value.op, sql: text(value.sql)};
    case 'prepare': return {op: value.op, sql: text(value.sql), ...(value.integerMode === undefined ? {} : {integerMode: mode(value.integerMode)})};
    case 'get': case 'all': case 'run': return {op: value.op, sql: text(value.sql), values: values(value.values)};
    case 'statement': {
      const {action} = value;
      if (action !== 'bind' && action !== 'get' && action !== 'getTyped' && action !== 'all' && action !== 'run' && action !== 'reset' && action !== 'finalize') throw new TypeError('SQLITE_WORKER_STATEMENT_ACTION_INVALID');
      if (typeof value.array !== 'boolean') throw new TypeError('SQLITE_WORKER_ROW_MODE_INVALID');
      return {op: 'statement', token: number(value.token), action, values: values(value.values), array: value.array};
    }
    case 'function': return {op: 'function', key: number(value.key), name: text(value.name), arity: number(value.arity), options: options(value.options), ...(value.callbackTimeoutMs===undefined?{}:{callbackTimeoutMs:callbackTimeout(value.callbackTimeoutMs)})};
    case 'authorizer': return {op:'authorizer',key:value.key===null?null:number(value.key),callbackTimeoutMs:callbackTimeout(value.callbackTimeoutMs)};
    case 'hook': {
      const hook = value.hook;
      if (hook !== 'commit' && hook !== 'rollback' && hook !== 'update') throw new TypeError('SQLITE_WORKER_HOOK_INVALID');
      return {op: 'hook', hook, key: value.key === null ? null : number(value.key), callbackTimeoutMs: callbackTimeout(value.callbackTimeoutMs)};
    }
    case 'configure': {
      if (value.option === 'integerMode') return {op: 'configure', option: 'integerMode', value: mode(value.value)};
      if (value.option === 'busyTimeout') return {op: 'configure', option: 'busyTimeout', value: number(value.value)};
      throw new TypeError('SQLITE_WORKER_CONFIGURATION_INVALID');
    }
    case 'observe': return {op: 'observe', rules: value.rules === null ? null : sqlObservations(value.rules)};
    case 'pluginPolicy': return {op: 'pluginPolicy', policy: value.policy === null ? null : pluginDataPolicy(value.policy)};
    case 'errorMessages': return {op: 'errorMessages', messages: sqlErrorMessages(value.messages)};
    case 'backup': {
      if(value.filenameIsDestination!==undefined&&typeof value.filenameIsDestination!=='boolean')throw new TypeError('SQLITE_WORKER_BACKUP_DIRECTION_INVALID');
      return {op:'backup',filename:text(value.filename),filenameIsDestination:value.filenameIsDestination??true};
    }
    case 'backupStep': {
      if (value.pages !== -1) number(value.pages);
      return {op: 'backupStep', token: number(value.token), pages: value.pages === -1 ? -1 : number(value.pages)};
    }
    case 'backupFinish': return {op: 'backupFinish', token: number(value.token)};
    case 'close': return {op: 'close'};
    default: throw new TypeError('SQLITE_WORKER_COMMAND_INVALID');
  }
}

/** Only the ID crosses threads; the original callback exception stays at its owner. */
export class RemoteScalarError extends Error {
  constructor(readonly call: number) {super('SQLITE_SCALAR_CALLBACK_FAILED');}
}
export type Failure =
  | {readonly kind: 'sqlite'; readonly errno: number; readonly operation: string; readonly cause?: Failure; readonly input?: SqlInputDiagnostic; readonly triggerMessage?: string}
  | {readonly kind: 'callback'; readonly call: number}
  | {readonly kind: 'aggregate'; readonly errors: readonly Failure[]; readonly cause?: Failure}
  | {readonly kind: 'error'; readonly code: string};
export function failure(cause: unknown, depth = 0): Failure {
  if (depth > 12) return {kind: 'error', code: 'SQLITE_WORKER_CAUSE_DEPTH'};
  if (cause instanceof RemoteScalarError) return {kind: 'callback', call: cause.call};
  if (cause instanceof NativeSqliteError) return {kind: 'sqlite', errno: cause.errno, operation: cause.operation, ...(cause.cause === undefined ? {} : {cause: failure(cause.cause, depth + 1)}), ...(cause.input === undefined ? {} : {input: cause.input}), ...(cause.triggerMessage === undefined ? {} : {triggerMessage: cause.triggerMessage})};
  if (cause instanceof AggregateError) return {kind: 'aggregate', errors: cause.errors.map((item: unknown) => failure(item, depth + 1)), ...(cause.cause === undefined ? {} : {cause: failure(cause.cause, depth + 1)})};
  return {kind: 'error', code: cause instanceof Error && /^SQLITE_[A-Z_]+$/.test(cause.message) ? cause.message : 'SQLITE_WORKER_OPERATION_FAILED'};
}
export function decodeFailure(value: unknown, callbacks: ReadonlyMap<number, unknown>, depth = 0, messages: ReadonlySet<string> = new Set()): unknown {
  if (depth > 12 || !record(value)) return new Error('SQLITE_WORKER_FAILURE_INVALID');
  if (value.kind === 'callback' && typeof value.call === 'number') return callbacks.has(value.call) ? callbacks.get(value.call) : new Error('SQLITE_SCALAR_CALLBACK_CAUSE_MISSING');
  const cause = value.cause === undefined ? undefined : {cause: decodeFailure(value.cause, callbacks, depth + 1, messages)};
  if (value.kind === 'sqlite' && typeof value.errno === 'number' && typeof value.operation === 'string') {
    const input = record(value.input) && value.input.kind === 'missing-column' && typeof value.input.column === 'string'
      ? sqlInputDiagnostic(`no such column: ${value.input.column}`) : undefined;
    if (value.input !== undefined && (input === undefined || value.errno !== 1 || value.operation !== 'prepare')) return new Error('SQLITE_WORKER_FAILURE_INVALID');
    const triggerMessage = sqlTriggerMessage(value.errno, value.operation, value.triggerMessage, messages);
    if (value.triggerMessage !== undefined && triggerMessage === undefined) return new Error('SQLITE_WORKER_FAILURE_INVALID');
    return new NativeSqliteError(value.errno, value.operation, {...cause, ...(input === undefined ? {} : {input}), ...(triggerMessage === undefined ? {} : {triggerMessage})});
  }
  if (value.kind === 'aggregate' && Array.isArray(value.errors)) return new AggregateError(value.errors.map(item => decodeFailure(item, callbacks, depth + 1, messages)), 'SQLITE_WORKER_CLEANUP_FAILED', cause);
  return new Error(value.kind === 'error' && typeof value.code === 'string' && /^SQLITE_[A-Z_]+$/.test(value.code) ? value.code : 'SQLITE_WORKER_FAILURE_INVALID', cause);
}
