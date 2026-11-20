import { getCurrentWindow } from "@tauri-apps/api/window";
import type { WindowFileDropEvent } from "../contracts/fileDrop";
import {desktopBridge} from './desktopTransport';

/** Keep the original Tauri window subscription and unlisten ownership. */
export function subscribeWindowFileDrop(listener: (event: WindowFileDropEvent) => void): Promise<() => void> {
  const bridge = desktopBridge(); if (bridge) return Promise.resolve(bridge.fileDrop(listener));
  return getCurrentWindow().onDragDropEvent(event => listener(event.payload));
}
