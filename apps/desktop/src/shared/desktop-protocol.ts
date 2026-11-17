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

export interface DesktopBridge {
  readonly protocolVersion: 1;
  ping(): Promise<DesktopProbe>;
  subscribeStatus(listener: (status: CoreStatus) => void): () => void;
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
