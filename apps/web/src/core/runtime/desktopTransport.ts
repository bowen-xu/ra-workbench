import type {DesktopBridge, DesktopPlatform, DesktopRuntimeFailure} from '../../../../desktop/src/shared/desktop-protocol';

export function desktopBridge(): DesktopBridge | undefined {
  if (typeof window === 'undefined' || !('researchAssistantDesktop' in window)) return undefined;
  const value: unknown = window.researchAssistantDesktop;
  if (value === null || typeof value !== 'object' || !('protocolVersion' in value) || value.protocolVersion !== 2
    || !('invoke' in value) || typeof value.invoke !== 'function' || !('listen' in value) || typeof value.listen !== 'function'
    || !('window' in value) || value.window === null || typeof value.window !== 'object') return undefined;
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
