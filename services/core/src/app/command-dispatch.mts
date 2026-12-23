import {ApplicationHandleError} from '../runtime/app-handle.mts';
import {CommandArgumentsError, UnknownCommandError} from './command-arguments.mts';
import type {CommandContext} from './command-context.mts';
import {executeCoreCommand} from './command-execution.mts';
import {encodeCoreCommandError} from './command-errors.mts';
import {encodeCoreCommandResult} from './command-results.mts';
import type {CommandReply, CommandRuntimeFailure} from './command-protocol.mts';
import {dispatchExtensionCommand, isExtensionCommand} from './extension-commands.mts';
import {dispatchPluginOperation, PLUGIN_OPERATION_COMMAND} from '../runtime-plugins/host-operations/index.mts';
export type {CommandReply, CommandRuntimeFailure} from './command-protocol.mts';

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
const READ_ONLY_COMMAND_PREFIXES = ['list_', 'get_', 'read_', 'load_', 'query_', 'search_', 'preview_', 'check_', 'suggest_', 'application_update_status', 'agent_list_', 'agent_read_', 'agent_search_', 'agent_find_', 'agent_preview_', 'hbs_read_', 'core_list_', 'core_font_', 'core_embed_'] as const;
function mayTriggerNoteProjectionWrite(command: string): boolean {
  return !READ_ONLY_COMMAND_PREFIXES.some(prefix => command.startsWith(prefix));
}

export async function dispatchCoreCommand(context: CommandContext, requestId: string, command: string, payload: Uint8Array): Promise<CommandReply> {
  if (command === PLUGIN_OPERATION_COMMAND) return dispatchPluginOperation(context, requestId, payload);
  if (isExtensionCommand(command)) return dispatchExtensionCommand(context, requestId, command, payload);
  const identity = {requestId, command}; let result: unknown;
  try {
    if (mayTriggerNoteProjectionWrite(command)) {
      await context.application.tryState('BootstrapResources')?.ensureProjectionReady();
    }
    result = await executeCoreCommand(context, command, payload);
  } catch (cause) {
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
