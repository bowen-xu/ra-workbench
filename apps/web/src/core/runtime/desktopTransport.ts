import type {DesktopBridge, DesktopPlatform, DesktopRuntimeFailure} from '../../../../desktop/src/shared/desktop-protocol';
import {decodeJsonValue, encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

function object(value: unknown): value is Record<string, unknown> {return value !== null && typeof value === 'object' && !Array.isArray(value);}
function functionAt(value: Record<string, unknown>, key: string): boolean {return typeof value[key] === 'function';}
function platformShape(value: unknown): value is DesktopPlatform {
 if(!object(value)||!object(value.dialog)||!functionAt(value.dialog,'open')||!functionAt(value.dialog,'save')||!functionAt(value.dialog,'confirm')
   ||!object(value.clipboard)||!functionAt(value.clipboard,'readText')||!object(value.paths)||!functionAt(value.paths,'downloads')||!functionAt(value.paths,'join')
   ||!object(value.opener)||!functionAt(value.opener,'openWeb')||!functionAt(value.opener,'openPath')||!functionAt(value.opener,'reveal'))return false;
 return true;
}

export function desktopBridge(): DesktopBridge | undefined {
  if (typeof window === 'undefined' || !('researchAssistantDesktop' in window)) return undefined;
  const value: unknown = window.researchAssistantDesktop;
  if (value === null || typeof value !== 'object' || !('protocolVersion' in value) || value.protocolVersion !== 2
    || !('invoke' in value) || typeof value.invoke !== 'function' || !('listen' in value) || typeof value.listen !== 'function'
    || !('fileDrop' in value) || typeof value.fileDrop !== 'function' || !('platform' in value) || !platformShape(value.platform)
    || !('window' in value) || !object(value.window) || !functionAt(value.window,'hide') || !functionAt(value.window,'isVisible') || !functionAt(value.window,'setZoom')) return undefined;
  return value as DesktopBridge;
}
export function hasElectronBridge(): boolean {return desktopBridge() !== undefined;}
export function desktopOperationError(cause: unknown): Error {
  if (cause instanceof Error) return cause;
  if (cause !== null && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string'
    && 'message' in cause && typeof cause.message === 'string') return Object.assign(new Error(cause.message), cause);
  return Object.assign(new Error('Desktop operation failed', {cause}), {code: 'DESKTOP_OPERATION_FAILED'});
}
export async function desktopPlatformOperation<T>(operation: (platform: DesktopPlatform) => Promise<T>): Promise<T> {
  const bridge = desktopBridge();
  if (!bridge?.platform) throw Object.assign(new Error('Desktop platform bridge is unavailable'), {code: 'DESKTOP_PLATFORM_UNAVAILABLE'});
  try {return await operation(bridge.platform);} catch (cause) {throw desktopOperationError(cause);}
}
function runtimeError(command: string, requestId: string, failure: DesktopRuntimeFailure): Error {
  return Object.assign(new Error(failure.message), failure, {command, requestId});
}
export async function invokeDesktop<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const bridge = desktopBridge(); if (!bridge) throw Object.assign(new Error('Desktop bridge is unavailable'), {code: 'DESKTOP_BRIDGE_UNAVAILABLE'});
  const reply = await bridge.invoke(command, JSON.stringify(args ?? {}));
  if (reply.command !== command) throw Object.assign(new Error('Desktop command reply does not match the request'), {code: 'DESKTOP_COMMAND_REPLY_INVALID'});
  if (!reply.ok) {
    if (reply.error.kind === 'declared') {const failure: unknown = JSON.parse(reply.error.json); throw failure;}
    throw runtimeError(command, reply.requestId, reply.error.failure);
  }
  if (reply.result.kind === 'bytes') return reply.result.bytes as T;
  const value: unknown = JSON.parse(reply.result.json); return value as T;
}

/** Exact plugin JSON uses the existing string bridge without changing other commands. */
export async function invokeDesktopExact<T extends JsonValue>(command: string, args: JsonValue): Promise<T> {
  const bridge = desktopBridge(); if (!bridge) throw Object.assign(new Error('Desktop bridge is unavailable'), {code: 'DESKTOP_BRIDGE_UNAVAILABLE'});
  let json: string;
  try {json = new TextDecoder().decode(encodeJsonValue(args));}
  catch (cause) {throw Object.assign(new Error('插件请求不是有效的精确 JSON', {cause}), {code: 'plugin_transport_payload_invalid'});}
  const reply = await bridge.invoke(command, json);
  if (reply.command !== command) throw Object.assign(new Error('Desktop command reply does not match the request'), {code: 'DESKTOP_COMMAND_REPLY_INVALID'});
  if (!reply.ok) {
    if (reply.error.kind === 'declared') throw decodeJsonValue(new TextEncoder().encode(reply.error.json));
    throw runtimeError(command, reply.requestId, reply.error.failure);
  }
  if (reply.result.kind !== 'json') throw Object.assign(new Error('Desktop command did not return JSON'), {code: 'DESKTOP_COMMAND_REPLY_INVALID'});
  return decodeJsonValue(new TextEncoder().encode(reply.result.json)) as T;
}
