import {ApplicationHandleError} from '../../runtime/app-handle.mts';
import {CommandArgumentsError, isCommandName, UnknownCommandError, type CommandName} from '../../app/command-arguments.mts';
import type {CommandContext} from '../../app/command-context.mts';
import {executeCoreCommand} from '../../app/command-execution.mts';
import {encodeCoreCommandError} from '../../app/command-errors.mts';
import {encodeCoreCommandResult} from '../../app/command-results.mts';
import type {CommandReply, CommandRuntimeFailure} from '../../app/command-protocol.mts';
import {runtimePluginsCommands} from '../../app/commands/runtime-plugins.mts';
import {decodeJsonValue, encodeJsonValue, isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';

const nativeOperationNames = new Set<CommandName>(runtimePluginsCommands.map(binding => binding.name));

function causeCode(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, 'code');
  return descriptor && 'value' in descriptor && typeof descriptor.value === 'string'
    && /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/u.test(descriptor.value) ? descriptor.value : undefined;
}

function runtimeFailure(code: string, message: string, phase: CommandRuntimeFailure['phase'], cause: unknown): CommandRuntimeFailure {
  const originalCode = causeCode(cause);
  return {code, message, phase, ...(originalCode === undefined ? {} : {causeCode: originalCode})};
}

function unknownOperation(requestId: string, operation: string): CommandReply {
  return {requestId, command: operation, ok: false, error: {
    kind: 'runtime',
    failure: {code: 'UNKNOWN_PLUGIN_OPERATION', message: '插件请求的操作未由当前 Native 角色声明。', phase: 'arguments'},
  }};
}

/** Execute one declared Native operation without entering the renderer command
 * dispatcher. The operation registry is assembled from the runtime owner, while
 * reply encoding remains identical to the legacy command boundary. */
export async function executePluginNativeOperation(context: CommandContext, requestId: string,
  operation: string, packageKey: string, payload: Uint8Array): Promise<CommandReply> {
  if (!isCommandName(operation) || !nativeOperationNames.has(operation)) return unknownOperation(requestId, operation);
  let decoded: ReturnType<typeof decodeJsonValue>;
  try {decoded = decodeJsonValue(payload);} catch {
    return {requestId, command: operation, ok: false, error: {
      kind: 'runtime',
      failure: {code: 'PLUGIN_NATIVE_OPERATION_PAYLOAD_INVALID', message: '插件操作负载不是有效的 JSON。', phase: 'arguments'},
    }};
  }
  if (!isJsonObject(decoded) || Object.hasOwn(decoded, 'packageKey')) {
    return {requestId, command: operation, ok: false, error: {
      kind: 'runtime',
      failure: {code: 'PLUGIN_NATIVE_OPERATION_PAYLOAD_INVALID', message: '插件操作负载的身份字段无效。', phase: 'arguments'},
    }};
  }
  const identity = {requestId, command: operation};
  let result: unknown;
  try {
    result = await executeCoreCommand(context, operation, encodeJsonValue({...decoded, packageKey}));
  } catch (cause) {
    if (cause instanceof CommandArgumentsError) return {...identity, ok: false, error: {kind: 'runtime', failure: {
      code: cause.code, message: cause.message, phase: 'arguments', diagnostic: cause.diagnostic,
      ...(cause.causeCode === undefined ? {} : {causeCode: cause.causeCode}),
    }}};
    if (cause instanceof UnknownCommandError || cause instanceof ApplicationHandleError) return {...identity, ok: false,
      error: {kind: 'runtime', failure: {code: cause.code, message: cause.message, phase: 'execute'}}};
    try {
      const bytes = encodeCoreCommandError(operation, cause);
      if (bytes !== null) return {...identity, ok: false, error: {kind: 'declared', bytes}};
    } catch (encodingCause) {
      return {...identity, ok: false, error: {kind: 'runtime', failure:
        runtimeFailure('PLUGIN_NATIVE_OPERATION_ERROR_ENCODING_FAILED', '插件操作错误编码失败。', 'error', encodingCause)}};
    }
    return {...identity, ok: false, error: {kind: 'runtime', failure:
      runtimeFailure('PLUGIN_NATIVE_OPERATION_UNDECLARED_FAILURE', '插件操作返回了未声明的失败。', 'execute', cause)}};
  }
  try {
    return {...identity, ok: true, result: encodeCoreCommandResult(operation, result)};
  } catch (cause) {
    return {...identity, ok: false, error: {kind: 'runtime', failure:
      runtimeFailure('PLUGIN_NATIVE_OPERATION_RESULT_ENCODING_FAILED', '插件操作结果编码失败。', 'result', cause)}};
  }
}
