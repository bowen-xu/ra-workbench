import { isAppPreview } from "./appRuntime";
import {hasElectronBridge, desktopPlatformOperation} from './desktopTransport';
export const downloadDir = (): Promise<string> => isAppPreview() ? Promise.resolve("mock://downloads")
  : hasElectronBridge() ? desktopPlatformOperation(platform => platform.paths.downloads()) : Promise.reject(new Error('DESKTOP_PATH_UNAVAILABLE'));
export const join = (...parts: string[]): Promise<string> => isAppPreview() ? Promise.resolve(parts.join("/"))
  : hasElectronBridge() ? desktopPlatformOperation(platform => platform.paths.join(parts)) : Promise.reject(new Error('DESKTOP_PATH_UNAVAILABLE'));
