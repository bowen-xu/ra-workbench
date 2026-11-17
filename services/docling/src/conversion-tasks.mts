export { ServiceControl } from "./control.mts";

export type ConversionStage = "queued" | "parsing" | "exporting" | "cancelling";
export interface TaskProgress { readonly stage: ConversionStage; readonly completedPages: number; readonly totalPages: number; }
export class TaskError extends Error {
  readonly status: number;
  constructor(status: number) { super(`DOCLING_TASK_${status}`); this.status = status; }
}
export class ConversionTask {
  readonly controller = new AbortController();
  #done = 0;
  #total = 0;
  #stage: ConversionStage = "queued";
  readonly owner: string;
  readonly created: number;
  constructor(owner: string, created: number) { this.owner = owner; this.created = created; }
  cancel(): void { this.controller.abort(); }
  cancelled(): Promise<void> {
    if (this.controller.signal.aborted) return Promise.resolve();
    return new Promise((resolve) => this.controller.signal.addEventListener("abort", () => resolve(), { once: true }));
  }
  stage(value: ConversionStage): void { this.#stage = value; }
  pages(done: number, total: number): void { this.#done = Math.max(this.#done, done); this.#total = total; this.#stage = "parsing"; }
  snapshot(): TaskProgress { return { stage: this.controller.signal.aborted ? "cancelling" : this.#stage,
    completedPages: this.#done, totalPages: this.#total }; }
}

/** The original cancellation tombstone survives a request still in transit. */
export class ConversionTasks {
  readonly #tasks = new Map<string, ConversionTask>();
  readonly #now: () => number;
  constructor(now: () => number = () => performance.now()) { this.#now = now; }
  #expire(): void {
    for (const [id, task] of this.#tasks) if (this.#now() - task.created >= 120_000 && task.controller.signal.aborted) this.#tasks.delete(id);
  }
  register(id: string, owner: string): ConversionTask {
    this.#expire();
    const existing = this.#tasks.get(id);
    if (existing) throw new TaskError(existing.owner === owner && existing.controller.signal.aborted ? 410 : 409);
    if (this.#tasks.size >= 128) throw new TaskError(429);
    const task = new ConversionTask(owner, this.#now()); this.#tasks.set(id, task); return task;
  }
  remove(id: string): void { this.#tasks.delete(id); }
  cancelAll(): void { for (const task of this.#tasks.values()) task.cancel(); }
  owned(id: string, owner: string, cancel: boolean): ConversionTask {
    const existing = this.#tasks.get(id);
    if (existing) {
      if (existing.owner !== owner) throw new TaskError(404);
      if (cancel) existing.cancel();
      return existing;
    }
    if (!cancel) throw new TaskError(404);
    this.#expire();
    if (this.#tasks.size >= 128) throw new TaskError(429);
    const task = new ConversionTask(owner, this.#now()); task.cancel(); this.#tasks.set(id, task); return task;
  }
}
