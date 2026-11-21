import { isAppPreview } from "./appRuntime";
import { openBrowserPage } from "./browserAdapter";
import {hasElectronBridge, desktopPlatformOperation} from './desktopTransport';
// Authentication is still simulated in preview; user web links use the browser adapter.
export const openUrl = (url: string | URL): Promise<void> => isAppPreview() ? Promise.resolve() : openBrowserPage(String(url));
export const openPath = (path: string, application?: string): Promise<void> => isAppPreview() ? Promise.resolve()
  : hasElectronBridge() ? desktopPlatformOperation(platform => platform.opener.openPath(path, application)) : Promise.reject(new Error('DESKTOP_OPENER_UNAVAILABLE'));
export const revealItemInDir = (paths: string | string[]): Promise<void> => isAppPreview() ? Promise.resolve()
  : hasElectronBridge() ? desktopPlatformOperation(platform => platform.opener.reveal(typeof paths === 'string' ? [paths] : paths)) : Promise.reject(new Error('DESKTOP_OPENER_UNAVAILABLE'));
