import {decodeJsonValue, encodeJsonValue, isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {CommandContext} from '../../app/command-context.mts';
import type {CommandReply} from '../../app/command-protocol.mts';
import {ApplicationHandleError} from '../../runtime/app-handle.mts';
import {RuntimePluginError, type RuntimePluginPackage} from '../index.mts';
function hasCapability(package_: RuntimePluginPackage, id: string, version: number | bigint | null): boolean {
  const manifest = package_.manifest, provides = manifest !== null && typeof manifest === 'object' && !Array.isArray(manifest) && 'provides' in manifest ? manifest.provides : undefined;
  return Array.isArray(provides) && provides.some(value => value !== null && typeof value === 'object' && !Array.isArray(value) && value.id === id
    && (version === null || typeof value.version === 'bigint' && value.version === BigInt(version)));
}
import {PluginDataError} from '../../plugin-data/errors.mts';
import {PluginCacheError} from '../cache/errors.mts';
import {CORE_CACHE_CAPABILITY} from '../cache/service.mts';

/** The single wire command behind the SDK's plugin transport. */
export const PLUGIN_OPERATION_COMMAND = 'request_plugin_operation';

class PluginOperationError extends Error {
  constructor(readonly code: 'plugin_transport_payload_invalid' | 'plugin_operation_unavailable' | 'plugin_capability_unavailable',
    message: string, readonly details: Readonly<Record<string, JsonValue>> = {}) {super(message); this.name = 'PluginOperationError';}
  toJSON(): JsonValue {return {code: this.code, message: this.message, ...this.details};}
}
interface PluginOperationRequest {
  readonly packageKey: string; readonly capability: string; readonly operation: string; readonly payload: {readonly [key: string]: JsonValue};
  readonly requestId?: string;
  readonly valueFormat?: 'exact-json';
}
function decode(bytes: Uint8Array): PluginOperationRequest {
  let value: JsonValue;
  try {value = decodeJsonValue(bytes);} catch {throw new PluginOperationError('plugin_transport_payload_invalid', '插件请求不是有效的 JSON。');}
  if (!isJsonObject(value) || Object.keys(value).some(key => !['packageKey', 'capability', 'operation', 'payload', 'requestId', 'valueFormat'].includes(key)))
    throw new PluginOperationError('plugin_transport_payload_invalid', '插件请求包含未知字段。');
  const {packageKey, capability, operation, requestId} = value, payload = value.payload ?? {};
  const valueFormat = value.valueFormat;
  if (valueFormat !== undefined && valueFormat !== 'exact-json')
    throw new PluginOperationError('plugin_transport_payload_invalid', '插件请求编码无效。');
  if (requestId !== undefined && (typeof requestId !== 'string' || requestId.length === 0 || requestId.length > 128))
    throw new PluginOperationError('plugin_transport_payload_invalid', '插件请求标识无效。');
  if (typeof packageKey !== 'string' || typeof capability !== 'string' || typeof operation !== 'string' || !isJsonObject(payload)
    || Object.hasOwn(payload, 'packageKey')) throw new PluginOperationError('plugin_transport_payload_invalid', '插件请求的身份或内容无效。');
  return {packageKey, capability, operation, payload, ...(requestId === undefined ? {} : {requestId: requestId as string}),
    ...(valueFormat === undefined ? {} : {valueFormat})};
}

function sanitizedCauseTag(cause: unknown): string | null {
  if (typeof cause === 'object' && cause !== null && 'code' in cause && typeof cause.code === 'string' && /^[A-Za-z0-9_.-]{1,64}$/u.test(cause.code)) {
    return cause.code;
  }
  if (cause instanceof Error && /^[A-Za-z0-9_.-]{1,64}$/u.test(cause.name) && cause.name !== 'Error') {
    return cause.name;
  }
  return null;
}

/** Selects the operation by capability, then checks the discovered package's
 * own declaration. Domain results and errors keep their original encoding. */
export async function dispatchPluginOperation(context: CommandContext, requestId: string, bytes: Uint8Array,
): Promise<CommandReply> {
  const identity = {requestId, command: PLUGIN_OPERATION_COMMAND};
  const declared = (error: JsonValue): CommandReply => ({...identity, ok: false, error: {kind: 'declared', bytes: encodeJsonValue(error)}});
  let request: PluginOperationRequest | undefined;
  try {
    request = decode(bytes);
    // Core's own cache of a package (ADR 0018). It is selected before any
    // operation a package declares, so no package can stand in for it.
    if (request.capability === CORE_CACHE_CAPABILITY) {
      if (request.valueFormat !== undefined)
        throw new PluginOperationError('plugin_transport_payload_invalid', '缓存操作不支持精确编码。');
      const cache = context.application.tryState('PluginCacheService');
      if (cache === null)
        throw new PluginOperationError('plugin_operation_unavailable', '当前能力没有提供此操作。', {capability: request.capability, operation: request.operation});
      const result = await cache.run(request.packageKey, request.operation, request.payload);
      return {...identity, ok: true, result: {kind: 'json', bytes: encodeJsonValue(result)}};
    }
    // Operations a package declares itself run in its own backend.
    const data = context.application.tryState('PluginDataService');
    if (data !== null && await data.serves(request.packageKey, request.capability, request.operation)) {
      const opRequest = {packageKey: request.packageKey, capability: request.capability, operation: request.operation,
        payload: request.payload, ...(request.requestId === undefined ? {} : {requestId: request.requestId}),
        ...(request.valueFormat === undefined ? {} : {valueFormat: request.valueFormat})};
      if (request.valueFormat === undefined && typeof data.runTransport === 'function') {
        const result = await data.runTransport(opRequest);
        if (result.kind === 'bytes') return {...identity, ok: true, result: {kind: 'bytes', bytes: result.bytes}};
        return {...identity, ok: true, result: {kind: 'json', bytes: encodeJsonValue(result.value)}};
      }
      const result = await data.run(opRequest);
      return {...identity, ok: true, result: {kind: 'json', bytes: encodeJsonValue(result)}};
    }
    const package_: RuntimePluginPackage = await context.application.state('RuntimePluginCatalog').package(request.packageKey);
    const diagnostic = {capability: request.capability, operation: request.operation, packageKey: request.packageKey};
    if (!hasCapability(package_, request.capability, 1))
      throw new PluginOperationError('plugin_capability_unavailable', '插件包未声明请求的能力。', diagnostic);
    throw new PluginOperationError('plugin_operation_unavailable', '当前能力没有提供此操作。', diagnostic);
  } catch (cause) {
    if (cause instanceof PluginOperationError || cause instanceof RuntimePluginError || cause instanceof PluginDataError
      || cause instanceof PluginCacheError) return declared(cause.toJSON());
    if (cause instanceof ApplicationHandleError) return {...identity, ok: false, error: {kind: 'runtime', failure: {code: cause.code, message: cause.message, phase: 'execute'}}};
    const causeTag = sanitizedCauseTag(cause);
    console.error('[plugin-operation] unexpected failure:', {
      requestId,
      packageKey: request?.packageKey,
      capability: request?.capability,
      operation: request?.operation,
      errorName: cause instanceof Error ? cause.name : typeof cause,
      errorCode: causeTag,
    });
    const message = causeTag === null ? 'Core plugin operation failed' : `Core plugin operation failed (${causeTag})`;
    return {...identity, ok: false, error: {kind: 'runtime', failure: {code: 'CORE_PLUGIN_OPERATION_FAILED', message, phase: 'execute'}}};
  }
}
