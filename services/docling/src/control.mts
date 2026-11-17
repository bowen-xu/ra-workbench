// Port of docling-daemon/src/control.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70.
import { randomUUID } from "node:crypto";

export interface ServiceControlStatus {
  ready: boolean;
  stopping: boolean;
  clients: number;
  requests: number;
  port?: number;
}

export function statusLabel(status: ServiceControlStatus): string {
  if (status.stopping) return "状态：正在退出，等待当前处理结束";
  if (!status.ready) return "状态：正在启动／加载模型";
  if (status.requests > 0) return `状态：正在解析（${status.requests} 个任务）`;
  return "状态：运行中，等待解析";
}

/** One in-process stop intent is shared by the service and its desktop menu. */
export class ServiceControl {
  readonly signal: AbortSignal;
  readonly #stop = new AbortController();
  readonly #listeners = new Set<(status: ServiceControlStatus) => void>();
  #operation: string | undefined;
  #status: ServiceControlStatus = { ready: false, stopping: false, clients: 0, requests: 0 };
  constructor() { this.signal = this.#stop.signal; }
  stopping(): boolean { return this.signal.aborted; }
  requestStop(): string {
    this.#operation ??= randomUUID();
    this.#status = { ...this.#status, stopping: true };
    this.#stop.abort();
    this.#publish();
    return this.#operation;
  }
  operationId(): string | undefined { return this.#operation; }
  update(status: ServiceControlStatus): void {
    this.#status = { ...status, stopping: status.stopping || this.stopping() };
    this.#publish();
  }
  status(): ServiceControlStatus { return { ...this.#status }; }
  subscribe(listener: (status: ServiceControlStatus) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  stopped(): Promise<void> {
    if (this.stopping()) return Promise.resolve();
    return new Promise((resolve) => this.signal.addEventListener("abort", () => resolve(), { once: true }));
  }
  #publish(): void { for (const listener of this.#listeners) listener(this.status()); }
}
