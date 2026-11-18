import type { AppStore } from '../storage/app-store.mts';
import { DoclingCommandError, DoclingError } from './error.mts';
import { ParseControl } from './task-control.mts';
import type { ParseProgress } from './task-control.mts';

export interface ParseTaskStatus extends ParseProgress {
  id: string; state: 'running' | 'cancelling' | 'succeeded' | 'failed' | 'cancelled';
  parseRunId: string | null; error: DoclingCommandError | null;
}
type TaskResult = { runId: string } | { error: DoclingCommandError };
class Task {
  readonly control = new ParseControl();
  lastAccess = performance.now();
  result: TaskResult | null = null;
  status(): ParseTaskStatus {
    const result = this.result;
    const state = result ? 'runId' in result ? 'succeeded' : result.error.isCancelled() ? 'cancelled' : 'failed'
      : this.control.isCancelled() ? 'cancelling' : 'running';
    return { id: this.control.id, state, ...this.control.snapshot(),
      parseRunId: result && 'runId' in result ? result.runId : null,
      error: result && 'error' in result ? result.error : null };
  }
}

/** Bounded manual handles; persistent parse records remain repository-owned. */
export class ParseTasks {
  private readonly tasks = new Map<string, Task>();
  add(): Task {
    const now = performance.now();
    for (const [id, task] of this.tasks) {
      if (task.result && now - task.lastAccess >= 600_000) this.tasks.delete(id);
    }
    if (this.tasks.size >= 128) {
      let oldest: readonly [string, Task] | null = null;
      for (const entry of this.tasks) {
        if (entry[1].result && (!oldest || entry[1].lastAccess < oldest[1].lastAccess)) oldest = entry;
      }
      if (oldest) this.tasks.delete(oldest[0]);
    }
    if (this.tasks.size >= 128) throw new DoclingError('Request', '解析任务过多，请稍后重试');
    const task = new Task(); this.tasks.set(task.control.id, task); return task;
  }
  get(id: string): Task {
    const task = this.tasks.get(id);
    if (!task) throw new DoclingError('Request', '解析任务已过期，请重新解析');
    task.lastAccess = performance.now(); return task;
  }
}

export function start(store: AppStore, item: string, attachment: string, force: boolean): ParseTaskStatus {
  const selected = store.doclingPreparation();
  if (!selected) throw new DoclingError('Disconnected');
  const preparation = selected;
  const task = preparation.tasks.add();
  const initial = task.status();
  void runTask();
  async function runTask(): Promise<void> {
    try {
      const run = await preparation.prepareControlled(store, item, attachment, force, task.control);
      task.result = { runId: run.id };
    } catch (cause) {
      const error = cause instanceof DoclingError ? cause : new DoclingError('Request', '解析任务意外退出，请重试', { cause });
      task.result = { error: new DoclingCommandError(error) };
    } finally { task.lastAccess = performance.now(); }
  }
  return initial;
}
export function status(store: AppStore, id: string, cancel: boolean): ParseTaskStatus {
  const preparation = store.doclingPreparation();
  if (!preparation) throw new DoclingError('Disconnected');
  const task = preparation.tasks.get(id);
  if (cancel && !task.result) task.control.cancel();
  return task.status();
}
