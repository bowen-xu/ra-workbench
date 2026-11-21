import {hasElectronBridge, invokeDesktop} from './desktopTransport';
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
