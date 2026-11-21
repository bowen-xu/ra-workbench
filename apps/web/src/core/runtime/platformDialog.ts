import { diagnosticError } from "../services/diagnosticError";
import { getAppRuntime, isAppPreview } from "./appRuntime";
import {hasElectronBridge, desktopPlatformOperation} from './desktopTransport';
import type {DesktopDialogOptions, DesktopOpenOptions} from '../../../../desktop/src/shared/desktop-protocol';
import type {OpenDialogOptions, OpenDialogReturn} from '@research-assistant/workbench-sdk/platform';
export type OpenOptions = OpenDialogOptions;
export type SaveOptions = DesktopDialogOptions;
export function open<T extends OpenDialogOptions>(options?: T): Promise<OpenDialogReturn<T>> {
  const value = options as DesktopOpenOptions | undefined;
  const result = !isAppPreview() ? hasElectronBridge() ? desktopPlatformOperation(platform => platform.dialog.open(value))
    : Promise.reject(new Error('DESKTOP_DIALOG_UNAVAILABLE'))
    : Promise.resolve(value?.directory ? "/Users/preview/Documents" : "mock://selected-sample.pdf").then(path => value?.multiple ? [path] : path);
  return result as Promise<OpenDialogReturn<T>>;
}
export const save = (options?: SaveOptions): Promise<string | null> => isAppPreview() ? Promise.resolve("mock://export-result")
  : hasElectronBridge() ? desktopPlatformOperation(platform => platform.dialog.save(options)) : Promise.reject(new Error('DESKTOP_DIALOG_UNAVAILABLE'));

/** Await the real confirmation before admitting work. The desktop plugin's
 * injected window.confirm uses an obsolete command, so use its supported API. */
export async function confirm(message: string): Promise<boolean> {
  const desktop = getAppRuntime().mode === "desktop";
  const electron = desktop && hasElectronBridge();
  try {
    return electron ? await desktopPlatformOperation(platform => platform.dialog.confirm(message))
      : desktop ? Promise.reject(new Error('DESKTOP_DIALOG_UNAVAILABLE')) : await window.confirm(message);
  } catch (cause) {
    const diagnostic = diagnosticError(cause);
    if (desktop && typeof cause === "string" && /^dialog\.message not allowed(?:\.|$)/u.test(cause))
      diagnostic.cause = "permission_denied";
    const details = Object.entries(diagnostic)
      .filter(([key, value]) => ["code", "cause", "requestId", "turnId", "operationId", "taskId", "httpStatus"].includes(key)
        && (typeof value === "string" || typeof value === "number"))
      .map(([key, value]) => `${key}=${value}`);
    throw Object.assign(new Error(`PLATFORM_CONFIRMATION_FAILED：确认对话框未能完成（adapter=${electron ? "electron:dialog-confirm" : desktop ? "plugin:dialog|message" : "browser.confirm"}；${details.join("；")}）`, {cause}),
      {code: "PLATFORM_CONFIRMATION_FAILED", diagnostic});
  }
}
