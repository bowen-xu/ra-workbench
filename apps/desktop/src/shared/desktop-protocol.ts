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
/** Finite operations, never a channel name, Electron event or Node object. */
export interface DesktopBridge {
  readonly protocolVersion: 2;
  invoke(command: string, json: string): Promise<DesktopCommandReply>;
  listen(event: string, listener: (value: DesktopEvent) => void): Promise<() => void>;
  fileDrop(listener: (event: DesktopFileDropEvent) => void): () => void;
  readonly window: {
    hide(): Promise<void>;
    isVisible(): Promise<boolean>;
    setZoom(factor: number): Promise<void>;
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
