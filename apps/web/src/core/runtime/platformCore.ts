import {hasElectronBridge, invokeDesktop, invokeDesktopExact} from './desktopTransport';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import { getAppRuntime, isAppPreview } from "./appRuntime";
import {nativeCommandDiagnostics} from "./NativeCommandDiagnostics";
export {hasElectronBridge};
/** Native UI subscriptions are disabled when the preview adapter is selected. */
export function isDesktopRuntime(): boolean { return getAppRuntime().mode === "desktop"; }

/** IPC is fail-closed in preview, even if a caller misses its gateway override. */
export async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isAppPreview()) {
    if (hasElectronBridge()) return nativeCommandDiagnostics
      ? nativeCommandDiagnostics.observe(command, () => args === undefined ? invokeDesktop<T>(command) : invokeDesktop<T>(command, args))
      : args === undefined ? invokeDesktop<T>(command) : invokeDesktop<T>(command, args);
    throw new Error(`桌面桥不可用：${command}`);
  }
  const runtime = getAppRuntime();
  if (!runtime.invoke) throw new Error(`预览未覆盖平台调用：${command}`);
  return await runtime.invoke(command, args) as T;
}

/** Only desktop has a lossless JSON bridge; previews must opt in separately. */
export async function invokeExact<T extends JsonValue>(command: string, args: JsonValue): Promise<T> {
  if (getAppRuntime().mode !== "desktop" || !hasElectronBridge())
    throw Object.assign(new Error("当前工作台未接入精确 JSON 传输。"), {code: "plugin_transport_unavailable"});
  return nativeCommandDiagnostics
    ? nativeCommandDiagnostics.observe(command, () => invokeDesktopExact<T>(command, args))
    : invokeDesktopExact<T>(command, args);
}
