import {decodeJsonValue, encodeJsonValue, isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {CommandContext} from '../../app/command-context.mts';
import {isCommandName, type CommandName} from '../../app/command-arguments.mts';
import type {CommandReply} from '../../app/command-protocol.mts';
import {ApplicationHandleError} from '../../runtime/app-handle.mts';
import {RuntimePluginError, type RuntimePluginPackage} from '../index.mts';
import {hasCapability} from '../native/package.mts';
import {literatureOperations} from './literature.mts';
import {PluginDataError} from '../../plugin-data/errors.mts';

/** The single wire command behind the SDK's plugin transport. */
export const PLUGIN_OPERATION_COMMAND = 'request_plugin_operation';

type HostOperation = {readonly capabilities: readonly string[]} & (
  | {readonly kind: 'command'; readonly command: CommandName}
  | {readonly kind: 'service'; readonly run: (context: CommandContext, payload: JsonValue) => Promise<JsonValue>});

/** Operations are found by name and released by capability. No plugin id takes
 * part in routing. */
const registry: ReadonlyMap<string, HostOperation> = new Map<string, HostOperation>([
  ...literatureOperations.map(([command, capabilities]) => [command, {kind: 'command', command, capabilities}] as const),
]);
export function hostOperations(): readonly {readonly operation: string; readonly capabilities: readonly string[]}[] {
  return [...registry].map(([operation, {capabilities}]) => ({operation, capabilities}));
}

class PluginOperationError extends Error {
  constructor(readonly code: 'plugin_transport_payload_invalid' | 'plugin_operation_unavailable' | 'plugin_capability_unavailable',
    message: string, readonly details: Readonly<Record<string, JsonValue>> = {}) {super(message); this.name = 'PluginOperationError';}
  toJSON(): JsonValue {return {code: this.code, message: this.message, ...this.details};}
}
interface PluginOperationRequest {
  readonly packageKey: string; readonly capability: string; readonly operation: string; readonly payload: {readonly [key: string]: JsonValue};
  readonly requestId?: string;
}
function decode(bytes: Uint8Array): PluginOperationRequest {
  let value: JsonValue;
  try {value = decodeJsonValue(bytes);} catch {throw new PluginOperationError('plugin_transport_payload_invalid', '插件请求不是有效的 JSON。');}
  if (!isJsonObject(value) || Object.keys(value).some(key => !['packageKey', 'capability', 'operation', 'payload', 'requestId'].includes(key)))
    throw new PluginOperationError('plugin_transport_payload_invalid', '插件请求包含未知字段。');
  const {packageKey, capability, operation, requestId} = value, payload = value.payload ?? {};
  if (requestId !== undefined && (typeof requestId !== 'string' || requestId.length === 0 || requestId.length > 128))
    throw new PluginOperationError('plugin_transport_payload_invalid', '插件请求标识无效。');
  if (typeof packageKey !== 'string' || typeof capability !== 'string' || typeof operation !== 'string' || !isJsonObject(payload)
    || Object.hasOwn(payload, 'packageKey')) throw new PluginOperationError('plugin_transport_payload_invalid', '插件请求的身份或内容无效。');
  return {packageKey, capability, operation, payload, ...(requestId === undefined ? {} : {requestId: requestId as string})};
}

/** Selects the operation by capability, then checks the discovered package's
 * own declaration. Domain results and errors keep their original encoding. */
export async function dispatchPluginOperation(context: CommandContext, requestId: string, bytes: Uint8Array,
  dispatch: (context: CommandContext, requestId: string, command: string, payload: Uint8Array) => Promise<CommandReply>): Promise<CommandReply> {
  const identity = {requestId, command: PLUGIN_OPERATION_COMMAND};
  const declared = (error: JsonValue): CommandReply => ({...identity, ok: false, error: {kind: 'declared', bytes: encodeJsonValue(error)}});
  let request: PluginOperationRequest;
  try {
    request = decode(bytes);
    // Operations a package declares itself run in its own backend.
    const data = context.application.tryState('PluginDataService');
    if (data !== null && await data.serves(request.packageKey, request.capability, request.operation)) {
      const result = await data.run({packageKey: request.packageKey, capability: request.capability, operation: request.operation,
        payload: request.payload, ...(request.requestId === undefined ? {} : {requestId: request.requestId})});
      return {...identity, ok: true, result: {kind: 'json', bytes: encodeJsonValue(result)}};
    }
    const package_: RuntimePluginPackage = await context.application.state('RuntimePluginCatalog').package(request.packageKey);
    const selected = registry.get(request.operation), diagnostic = {capability: request.capability, operation: request.operation, packageKey: request.packageKey};
    if (!selected) {
      if (!isGenericNativeOperation(request.operation) || !hasNativeEntry(package_) || !hasCapability(package_, request.capability, 1))
        throw new PluginOperationError('plugin_operation_unavailable', '当前能力没有提供此操作。', diagnostic);
      const reply = await dispatch(context, requestId, request.operation, encodeJsonValue({...request.payload, packageKey: request.packageKey}));
      return {...reply, ...identity};
    }
    if (!selected.capabilities.includes(request.capability))
      throw new PluginOperationError('plugin_operation_unavailable', '当前能力没有提供此操作。', diagnostic);
    const missing = selected.capabilities.find(id => !hasCapability(package_, id, 1));
    if (missing !== undefined) throw new PluginOperationError('plugin_capability_unavailable', `插件包未声明 ${missing} v1。`, {...diagnostic, capability: missing});
    if (selected.kind === 'command') {
      const reply = await dispatch(context, requestId, selected.command, encodeJsonValue({...request.payload, packageKey: request.packageKey}));
      return {...reply, ...identity};
    }
    return {...identity, ok: true, result: {kind: 'json', bytes: encodeJsonValue(await selected.run(context, request.payload))}};
  } catch (cause) {
    if (cause instanceof PluginOperationError || cause instanceof RuntimePluginError || cause instanceof PluginDataError) return declared(cause.toJSON());
    if (cause instanceof ApplicationHandleError) return {...identity, ok: false, error: {kind: 'runtime', failure: {code: cause.code, message: cause.message, phase: 'execute'}}};
    return {...identity, ok: false, error: {kind: 'runtime', failure: {code: 'CORE_PLUGIN_OPERATION_FAILED', message: 'Core plugin operation failed', phase: 'execute'}}};
  }
}

function isGenericNativeOperation(operation: string): operation is CommandName {
  return operation.includes('_runtime_') && isCommandName(operation);
}

function hasNativeEntry(package_: RuntimePluginPackage): boolean {
  return isJsonObject(package_.manifest) && isJsonObject(package_.manifest.native);
}
