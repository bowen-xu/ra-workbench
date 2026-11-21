import type { WindowFileDropEvent } from "../contracts/fileDrop";
import {desktopBridge} from './desktopTransport';

/** Keep the Electron window subscription and unlisten ownership. */
export function subscribeWindowFileDrop(listener: (event: WindowFileDropEvent) => void): Promise<() => void> {
  const bridge = desktopBridge(); if (bridge) return Promise.resolve(bridge.fileDrop(listener));
  return Promise.reject(new Error('DESKTOP_FILE_DROP_UNAVAILABLE'));
}
