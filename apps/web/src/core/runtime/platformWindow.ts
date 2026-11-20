import {getCurrentWindow as tauriWindow} from '@tauri-apps/api/window';
import {getCurrentWebview as tauriWebview} from '@tauri-apps/api/webview';
import {desktopBridge, desktopOperationError} from './desktopTransport';

export interface PlatformWindow {
  hide(): Promise<void>;
  isVisible(): Promise<boolean>;
  onCloseRequested(handler: (event: {preventDefault(): void}) => void | Promise<void>): Promise<() => void>;
}
export function getCurrentWindow(): PlatformWindow {
  const bridge = desktopBridge(); if (!bridge) return tauriWindow();
  return {
    async hide() {try {await bridge.window.hide();} catch (cause) {throw desktopOperationError(cause);}},
    async isVisible() {try {return await bridge.window.isVisible();} catch (cause) {throw desktopOperationError(cause);}},
    async onCloseRequested(handler) {
      return bridge.listen('desktop-window-close-request', () => {
        void handler({preventDefault() {}});
      });
    },
  };
}
export function getCurrentWebview(): Pick<ReturnType<typeof tauriWebview>, 'setZoom'> {
  const bridge = desktopBridge(); if (!bridge) return tauriWebview();
  return {async setZoom(factor) {try {await bridge.window.setZoom(factor);} catch (cause) {throw desktopOperationError(cause);}}};
}
