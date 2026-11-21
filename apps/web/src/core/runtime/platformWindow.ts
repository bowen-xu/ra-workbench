import {desktopBridge, desktopOperationError} from './desktopTransport';

export interface PlatformWindow {
  hide(): Promise<void>;
  isVisible(): Promise<boolean>;
  onCloseRequested(handler: (event: {preventDefault(): void}) => void | Promise<void>): Promise<() => void>;
}
export function getCurrentWindow(): PlatformWindow {
  const bridge = desktopBridge(); if (!bridge) return {
    async hide() { throw new Error('DESKTOP_WINDOW_UNAVAILABLE'); },
    async isVisible() { return false; },
    async onCloseRequested() { return () => {}; },
  };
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
export function getCurrentWebview(): {setZoom(factor: number): Promise<void>} {
  const bridge = desktopBridge(); if (!bridge) return {async setZoom() { throw new Error('DESKTOP_WEBVIEW_UNAVAILABLE'); }};
  return {async setZoom(factor) {try {await bridge.window.setZoom(factor);} catch (cause) {throw desktopOperationError(cause);}}};
}
