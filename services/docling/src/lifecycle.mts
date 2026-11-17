// Port of docling-daemon/src/main.rs lifecycle and service.rs admission guards.
import { randomUUID } from "node:crypto";
import { ConversionTasks, TaskError } from "./conversion-tasks.mts";
import type { ConversionTask } from "./conversion-tasks.mts";
import { ServiceControl } from "./control.mts";

export class Lifecycle {
  readonly leases = new Map<string, { client: string; seen: number }>();
  readonly tasks: ConversionTasks;
  readonly control: ServiceControl;
  readonly idleMs: number;
  readonly #now: () => number;
  #idle: number | undefined;
  #requests = 0;
  #draining = false;
  constructor(idleMs: number, control = new ServiceControl(), now: () => number = () => performance.now()) {
    this.idleMs = idleMs; this.control = control; this.#now = now;
    this.tasks = new ConversionTasks(now);
  }
  grant(client: string): string {
    if (this.#draining || this.control.stopping()) throw new TaskError(409);
    for (const [id, lease] of this.leases) if (lease.client === client) this.leases.delete(id);
    const id = randomUUID();
    this.leases.set(id, { client, seen: this.#now() });
    this.#idle = undefined;
    this.publishStatus();
    return id;
  }
  release(id: string): void { this.leases.delete(id); this.publishStatus(); }
  valid(id: string): boolean {
    const lease = this.leases.get(id);
    return !!lease && this.#now() - lease.seen < 30_000;
  }
  heartbeat(id: string): boolean {
    const lease = this.leases.get(id);
    if (!lease) return false;
    lease.seen = this.#now();
    return true;
  }
  counts(): { activeClientCount: number; activeRequestCount: number } {
    return { activeClientCount: this.leases.size, activeRequestCount: this.#requests };
  }
  /** Admission and shutdown are synchronous; no await may split this section. */
  admit(requestId: string, owner: string): { task: ConversionTask; release(): void } {
    if (this.#draining || this.control.stopping() || !this.valid(owner) || this.#requests >= 2) throw new TaskError(409);
    const task = this.tasks.register(requestId, owner);
    this.#requests++;
    this.publishStatus();
    let released = false;
    return { task, release: () => {
      if (released) return;
      released = true;
      this.tasks.remove(requestId);
      this.#requests = Math.max(0, this.#requests - 1);
      this.publishStatus();
    } };
  }
  beginShutdown(): string {
    const operation = this.control.requestStop();
    this.#draining = true;
    this.tasks.cancelAll();
    return operation;
  }
  shutdownIdle(): boolean {
    this.expire();
    if (this.leases.size || this.#requests) return false;
    this.#draining = true;
    return true;
  }
  expire(): void {
    for (const [id, lease] of this.leases) if (this.#now() - lease.seen >= 30_000) this.leases.delete(id);
  }
  snapshot(): Record<string, unknown> {
    this.expire();
    return { state: this.#draining || this.control.stopping() ? "draining" : "ready", ...this.counts(),
      shutdownOperationId: this.control.operationId() ?? null };
  }
  publishStatus(): void {
    this.control.update({ ...this.control.status(), clients: this.leases.size, requests: this.#requests,
      stopping: this.#draining || this.control.stopping() });
  }
  tick(): boolean {
    this.expire();
    if (this.control.stopping()) {
      this.beginShutdown();
      return this.#requests === 0;
    }
    if (this.#draining) return this.#requests === 0;
    if (this.leases.size || this.#requests) { this.#idle = undefined; return false; }
    this.#idle ??= this.#now();
    if (this.#now() - this.#idle < this.idleMs) return false;
    this.#draining = true;
    return true;
  }
}
