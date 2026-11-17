import {utilityProcess, type UtilityProcess} from 'electron';
import {randomUUID} from 'node:crypto';
import {decodeCoreStatus, type CoreStatus} from '../shared/desktop-protocol.js';

interface PendingRequest {
  readonly resolve: (status: CoreStatus) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export class CoreProcess {
  private readonly child: UtilityProcess;
  private readonly requests = new Map<string, PendingRequest>();
  private readonly listeners = new Set<(status: CoreStatus) => void>();
  private readonly exited: Promise<number>;
  private status: CoreStatus | undefined;
  private stopping = false;

  constructor(entry: string) {
    this.child = utilityProcess.fork(entry, [], {serviceName: 'Research Assistant Core'});
    this.exited = new Promise(resolve => this.child.once('exit', code => {
      this.stopping = true;
      for (const request of this.requests.values()) {
        clearTimeout(request.timer);
        request.reject(new Error(`CORE_PROCESS_EXITED: ${code}`));
      }
      this.requests.clear();
      this.listeners.clear();
      resolve(code);
    }));
    this.child.on('message', (value: unknown) => this.receive(value));
  }

  private receive(value: unknown): void {
    if (!value || typeof value !== 'object' || !('type' in value) || !('status' in value)) return;
    let status: CoreStatus;
    try {
      status = decodeCoreStatus(value.status);
    } catch {
      this.child.kill();
      return;
    }
    this.status = status;
    if (value.type === 'status') {
      for (const listener of this.listeners) listener(status);
    }
    if (value.type === 'response' && 'requestId' in value && typeof value.requestId === 'string') {
      const request = this.requests.get(value.requestId);
      if (!request) return;
      this.requests.delete(value.requestId);
      clearTimeout(request.timer);
      request.resolve(status);
    }
  }

  ping(): Promise<CoreStatus> {
    if (this.stopping) return Promise.reject(new Error('CORE_PROCESS_STOPPING'));
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.requests.delete(requestId);
        reject(new Error(`CORE_REQUEST_TIMEOUT: ${requestId}`));
      }, 5000);
      this.requests.set(requestId, {resolve, reject, timer});
      this.child.postMessage({type: 'ping', requestId});
    });
  }

  subscribe(listener: (status: CoreStatus) => void): () => void {
    this.listeners.add(listener);
    if (this.status) listener(this.status);
    return () => { this.listeners.delete(listener); };
  }

  async stop(): Promise<number> {
    if (!this.stopping) {
      this.stopping = true;
      this.child.postMessage({type: 'stop'});
    }
    const timer = setTimeout(() => this.child.kill(), 3000);
    try {
      return await this.exited;
    } finally {
      clearTimeout(timer);
    }
  }
}
