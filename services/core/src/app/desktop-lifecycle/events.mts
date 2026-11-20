export const APP_QUIT_REQUEST_EVENT = 'app-quit-request';
export interface DesktopQuitSurface {
  emit(event: string, payload: null): void | Promise<void>;
  mainWindow(): {emit(event: string, payload: null): void | Promise<void>} | null;
  report(message: string): void;
}
