import { downloadDir as nativeDownloadDir, join as nativeJoin } from "@tauri-apps/api/path";
import { isAppPreview } from "./appRuntime";
import {hasElectronBridge, desktopPlatformOperation} from './desktopTransport';
export const downloadDir: typeof nativeDownloadDir = () => isAppPreview() ? Promise.resolve("mock://downloads")
  : hasElectronBridge() ? desktopPlatformOperation(platform => platform.paths.downloads()) : nativeDownloadDir();
export const join: typeof nativeJoin = (...parts) => isAppPreview() ? Promise.resolve(parts.join("/"))
  : hasElectronBridge() ? desktopPlatformOperation(platform => platform.paths.join(parts)) : nativeJoin(...parts);
