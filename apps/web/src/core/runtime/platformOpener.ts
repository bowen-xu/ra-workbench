import { openPath as nativeOpenPath, revealItemInDir as nativeReveal } from "@tauri-apps/plugin-opener";
import { isAppPreview } from "./appRuntime";
import { openBrowserPage } from "./browserAdapter";
import {hasElectronBridge, desktopPlatformOperation} from './desktopTransport';
// Authentication is still simulated in preview; user web links use the browser adapter.
export const openUrl = (url: string | URL): Promise<void> => isAppPreview() ? Promise.resolve() : openBrowserPage(String(url));
export const openPath: typeof nativeOpenPath = (path, application) => isAppPreview() ? Promise.resolve()
  : hasElectronBridge() ? desktopPlatformOperation(platform => platform.opener.openPath(path, application)) : nativeOpenPath(path, application);
export const revealItemInDir: typeof nativeReveal = paths => isAppPreview() ? Promise.resolve()
  : hasElectronBridge() ? desktopPlatformOperation(platform => platform.opener.reveal(typeof paths === 'string' ? [paths] : paths)) : nativeReveal(paths);
