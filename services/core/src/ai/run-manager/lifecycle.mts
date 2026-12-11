// Original core/ai/run_manager/lifecycle.rs. Per-run task ownership retains the first uncertain diagnostic.
import { CancellationRegistry } from '../../agent/cancellation.mts';
import type { AppHandle } from '../../runtime/app-handle.mts';
import type { AppStore } from '../../storage/app-store.mts';
import type { JsonCredentialStore } from '../credential.mts';
import type { AiRun } from '../model.mts';
import type { CancellationSignal } from '../provider/cancellation.mts';
import { ProviderErrorKind, type ProviderError } from '../provider/model.mts';
import { AiError, AiCommandError, type AiFailureDetails } from '../error.mts';
import { GenerationStorageUnknown } from '../generation-storage-failure.mts';
import { executeRun, emitProgress, providerError, elapsedMs } from '../run-manager.mts';
import { finishRunGuarded, failStage as failStageIn } from '../run-state-repository.mts';
import type { SequenceCounter } from '../task-registry.mts';

class AtomicSequence implements SequenceCounter {
  private readonly value = new BigUint64Array(new SharedArrayBuffer(8));
  load(): bigint {
    return Atomics.load(this.value, 0);
  }
  fetchAdd(value: bigint): bigint {
    return Atomics.add(this.value, 0, value);
  }
}

export class AiRunManager {
  constructor(private readonly registry = new CancellationRegistry(), private readonly unknown = new Map<string, AiCommandError>(), private readonly tasks = new Set<Promise<void>>()) { }
  clone(): AiRunManager {
    return new AiRunManager(this.registry.clone(), this.unknown, this.tasks);
  }
  rememberTerminalUnknown(error: AiError): void {
    const runId = error.kind === 'RunTerminalUnknown' ? (error.detail as AiFailureDetails).runId
      : error.kind === 'GenerationStorageUnknown' && error.detail instanceof GenerationStorageUnknown ? error.detail.runId() : undefined;
    if (runId !== undefined && !this.unknown.has(runId)) {
      this.unknown.set(runId, AiCommandError.from(error));
    }
  }
  terminalUnknown(runId: string): AiCommandError | null {
    return this.unknown.get(runId) ?? null;
  }
  register(runId: string): CancellationSignal {
    try {
      return this.registry.register(runId, false);
    } catch {
      throw new AiError('InvalidInput', '该 AI 运行已启动或运行 ID 无效');
    }
  }
  async cancel(runId: string): Promise<boolean> {
    try {
      return await this.registry.cancel(runId);
    } catch {
      throw new AiError('TemporaryUnavailable');
    }
  }
  private remove(runId: string): void {
    try {
      this.registry.remove(runId);
    } catch { /* Original remove result is discarded. */ }
  }
  spawn(app: AppHandle, store: AppStore, credentials: JsonCredentialStore, run: AiRun, signal: CancellationSignal): void {
    const manager = this.clone();
    const task = (async () => {
      const sequence = new AtomicSequence();
      try {
        await executeRun(app, store, credentials, run, signal, sequence);
      } catch (cause) {
        const error = cause instanceof AiError ? cause : AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause)));
        if (error.kind === 'RunTerminalUnknown' || error.kind === 'GenerationStorageUnknown') {
          manager.rememberTerminalUnknown(error);
        } else {
          const status = error.kind === 'Canceled' ? 'canceled' : 'failed';
          const code = error.kind === 'Canceled' ? 'canceled' : error.code();
          try {
            await store.blocking(async (owner) => {
              await using guard = await owner.connection();
              await finishRunGuarded(guard, run.id, status, code, error.userMessage(), null);
            });
          } catch (settlement) {
            if (settlement instanceof AiError)
              manager.rememberTerminalUnknown(settlement);
          }
        }
      }
      manager.remove(run.id);
      emitProgress(app, run.id, sequence);
    })();
    this.tasks.add(task);
    void task.finally(() => this.tasks.delete(task));
  }
}

export async function failStage(store: AppStore, stageId: string, error: ProviderError, started: bigint): Promise<void> {
  const code = ProviderErrorKind.code(error.kind);
  const message = providerError(error).userMessage();
  const durationMs = elapsedMs(started);
  await store.query(db => failStageIn(db, stageId, code, message, durationMs));
}
