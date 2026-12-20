export interface CoreStatus {
  readonly protocolVersion: 1;
  readonly state: 'ready' | 'stopping';
  readonly processId: number;
}

export interface DesktopProbe {
  readonly protocolVersion: 1;
  readonly processId: number;
  readonly versions: Readonly<Record<string, string | undefined>>;
  readonly core: CoreStatus;
}

export interface DesktopProbeBridge {
  readonly protocolVersion: 1;
  ping(): Promise<DesktopProbe>;
  subscribeStatus(listener: (status: CoreStatus) => void): () => void;
}

export interface DesktopRuntimeFailure {
  readonly code: string;
  readonly message: string;
  readonly phase: 'arguments' | 'execute' | 'result' | 'error' | 'transport';
  readonly causeCode?: string;
  readonly diagnostic?: {readonly category: 'io' | 'syntax' | 'data' | 'eof'; readonly line: number; readonly column: number};
}
export type DesktopCommandReply = {readonly requestId: string; readonly command: string} & (
  {readonly ok: true; readonly result: {readonly kind: 'json'; readonly json: string} | {readonly kind: 'bytes'; readonly bytes: ArrayBuffer}}
  | {readonly ok: false; readonly error: {readonly kind: 'declared'; readonly json: string} | {readonly kind: 'runtime'; readonly failure: DesktopRuntimeFailure}}
);
export interface DesktopEvent {readonly event: string; readonly json: string}
export type DesktopFileDropEvent = {readonly type: 'leave'}
  | {readonly type: 'over'; readonly position: {readonly x: number; readonly y: number}}
  | {readonly type: 'enter' | 'drop'; readonly position: {readonly x: number; readonly y: number}; readonly paths: readonly string[]};
export type DesktopOperationReply<T> = {readonly ok: true; readonly value: T}
  | {readonly ok: false; readonly error: {readonly code: string; readonly message: string; readonly requestId: string}};
export interface DesktopDialogOptions {
  readonly title?: string; readonly defaultPath?: string;
  readonly filters?: readonly {readonly name: string; readonly extensions: readonly string[]}[];
  readonly canCreateDirectories?: boolean;
}
export const DESKTOP_WEB_PROTOCOLS = ['http:', 'https:'] as const;
export const DESKTOP_PLATFORM_CHANNELS = ['desktop:dialog-open', 'desktop:dialog-save', 'desktop:dialog-confirm', 'desktop:clipboard-text',
  'desktop:downloads', 'desktop:path-join', 'desktop:open-web', 'desktop:open-path', 'desktop:reveal', 'desktop:relaunch', 'desktop:export-svg-pdf'] as const;
export interface DesktopSvgToPdfRequest {
  readonly svg: string;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly background?: string;
}
export interface DesktopOpenOptions extends DesktopDialogOptions {
  readonly multiple?: boolean; readonly directory?: boolean; readonly recursive?: boolean;
  readonly pickerMode?: string; readonly fileAccessMode?: string;
}
export interface DesktopPlatform {
  readonly dialog: {
    open(options?: DesktopOpenOptions): Promise<string | string[] | null>;
    save(options?: DesktopDialogOptions): Promise<string | null>;
    confirm(message: string): Promise<boolean>;
  };
  readonly clipboard: {readText(): Promise<string>};
  readonly paths: {downloads(): Promise<string>; join(parts: readonly string[]): Promise<string>};
  readonly opener: {
    openWeb(url: string): Promise<void>;
    openPath(path: string, application?: string): Promise<void>;
    reveal(paths: readonly string[]): Promise<void>;
  };
  readonly process?: {
    relaunch(): Promise<void>;
  };
  readonly pdf?: {
    svgToPdf(input: DesktopSvgToPdfRequest): Promise<Uint8Array>;
  };
}
/** Finite operations, never a channel name, Electron event or Node object. */
export interface DesktopBridge {
  readonly protocolVersion: 2;
  invoke(command: string, json: string): Promise<DesktopCommandReply>;
  listen(event: string, listener: (value: DesktopEvent) => void): Promise<() => void>;
  fileDrop(listener: (event: DesktopFileDropEvent) => void): () => void;
  readonly platform: DesktopPlatform;
  readonly window: {
    hide(): Promise<void>;
    show?(): Promise<void>;
    isVisible(): Promise<boolean>;
    setZoom(factor: number): Promise<void>;
    setTrafficLightGeometry(geometry: DesktopTrafficLightGeometry): Promise<void>;
  };
}

export interface DesktopTrafficLightGeometry {
  readonly toolbarTop: number;
  readonly toolbarHeight: number;
  readonly zoomFactor: number;
}

/** Geometry shared by the Web toolbar and the native macOS traffic lights.
 * The position is derived from the renderer's actual toolbar rectangle; no
 * Tauri titlebar coordinate is reused. */
export const DESKTOP_WINDOW_TOOLBAR_HEIGHT = 36;
export const DESKTOP_MAC_TRAFFIC_LIGHT_SIZE = 16;
export const DESKTOP_MAC_TRAFFIC_LIGHT_X = 14;
export function desktopMacTrafficLightPosition({toolbarTop, toolbarHeight, zoomFactor}: DesktopTrafficLightGeometry): {readonly x: number; readonly y: number} {
  const scaledToolbarTop = toolbarTop * zoomFactor;
  const scaledToolbarHeight = toolbarHeight * zoomFactor;
  return {
    x: DESKTOP_MAC_TRAFFIC_LIGHT_X,
    y: Math.round(scaledToolbarTop + (scaledToolbarHeight - DESKTOP_MAC_TRAFFIC_LIGHT_SIZE) / 2),
  };
}

export function decodeCoreStatus(value: unknown): CoreStatus {
  if (!value || typeof value !== 'object' || !('protocolVersion' in value)
    || value.protocolVersion !== 1 || !('state' in value)
    || (value.state !== 'ready' && value.state !== 'stopping')
    || !('processId' in value) || typeof value.processId !== 'number'
    || !Number.isSafeInteger(value.processId) || value.processId < 1) {
    throw new Error('CORE_STATUS_INVALID');
  }
  return {protocolVersion: 1, state: value.state, processId: value.processId};
}
