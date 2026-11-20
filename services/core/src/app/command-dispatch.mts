import type {JsonErrorDiagnostic} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ApplicationHandleError} from '../runtime/app-handle.mts';
import {CommandArgumentsError, UnknownCommandError} from './command-arguments.mts';
import type {CommandContext} from './command-context.mts';
import {executeCoreCommand} from './command-execution.mts';
import {encodeCoreCommandError} from './command-errors.mts';
import {encodeCoreCommandResult, type EncodedCommandResult} from './command-results.mts';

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
function causeCode(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, 'code');
  return descriptor && 'value' in descriptor && typeof descriptor.value === 'string'
    && /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/u.test(descriptor.value) ? descriptor.value : undefined;
}
function runtimeFailure(code: string, message: string, phase: CommandRuntimeFailure['phase'], cause: unknown): CommandRuntimeFailure {
  const originalCode = causeCode(cause); return {code, message, phase, ...(originalCode === undefined ? {} : {causeCode: originalCode})};
}
/** One call of the original executor. Domain failures keep their original wire value;
 * framework failures retain request identity without cloning arbitrary exception objects.
 */
export async function dispatchCoreCommand(context: CommandContext, requestId: string, command: string, payload: Uint8Array): Promise<CommandReply> {
  const identity = {requestId, command}; let result: unknown;
  try {result = await executeCoreCommand(context, command, payload);} catch (cause) {
    if (cause instanceof CommandArgumentsError) return {...identity, ok: false, error: {kind: 'runtime', failure: {
      code: cause.code, message: cause.message, phase: 'arguments', diagnostic: cause.diagnostic,
      ...(cause.causeCode === undefined ? {} : {causeCode: cause.causeCode}),
    }}};
    if (cause instanceof UnknownCommandError || cause instanceof ApplicationHandleError) return {...identity, ok: false,
      error: {kind: 'runtime', failure: {code: cause.code, message: cause.message, phase: 'execute'}}};
    try {
      const bytes = encodeCoreCommandError(command, cause);
      if (bytes !== null) return {...identity, ok: false, error: {kind: 'declared', bytes}};
    } catch (encodingCause) {
      return {...identity, ok: false, error: {kind: 'runtime', failure:
        runtimeFailure('CORE_COMMAND_ERROR_ENCODING_FAILED', 'Core command error encoding failed', 'error', encodingCause)}};
    }
    return {...identity, ok: false, error: {kind: 'runtime', failure:
      runtimeFailure('CORE_COMMAND_UNDECLARED_FAILURE', 'Core command returned an undeclared failure', 'execute', cause)}};
  }
  try {return {...identity, ok: true, result: encodeCoreCommandResult(command, result)};} catch (cause) {
    return {...identity, ok: false, error: {kind: 'runtime', failure:
      runtimeFailure('CORE_COMMAND_RESULT_ENCODING_FAILED', 'Core command result encoding failed', 'result', cause)}};
  }
}
