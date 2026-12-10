import type {AppHandle} from '../runtime/app-handle.mts';
import type {AppStore} from '../storage/app-store.mts';
import type {JsonCredentialStore} from './credential.mts';
import {AiError} from './error.mts';
export interface SequenceCounter {load?(): bigint; fetchAdd(delta: bigint): bigint;}
import type {AiRun} from './model.mts';
import type {CancellationSignal} from './provider/cancellation.mts';

export const AI_TASK_KIND_PATTERN = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/u;

export type AiTaskExecutor = (
  app: AppHandle,
  store: AppStore,
  credentials: JsonCredentialStore,
  run: AiRun,
  signal: CancellationSignal,
  sequence: SequenceCounter,
) => Promise<void>;

export interface AiTaskRegistration {
  readonly taskKind: string;
  readonly usesSharedAgentCompatibility: boolean;
  readonly execute: AiTaskExecutor;
}

/** Registry of AI task executors keyed by declared task kind. */
export class AiTaskRegistry {
  private readonly entries = new Map<string, AiTaskRegistration>();

  register(entry: AiTaskRegistration): void {
    if (!AI_TASK_KIND_PATTERN.test(entry.taskKind)) {
      throw new AiError('InvalidInput', '无效的 AI 任务类型');
    }
    this.entries.set(entry.taskKind, entry);
  }

  unregister(taskKind: string): boolean {
    return this.entries.delete(taskKind);
  }

  get(taskKind: string): AiTaskRegistration | undefined {
    return this.entries.get(taskKind);
  }

  has(taskKind: string): boolean {
    return this.entries.has(taskKind);
  }

  usesSharedAgentCompatibility(taskKind: string): boolean | undefined {
    return this.entries.get(taskKind)?.usesSharedAgentCompatibility;
  }

  kinds(): readonly string[] {
    return [...this.entries.keys()];
  }
}

export const aiTaskRegistry = new AiTaskRegistry();

export function registerAiTask(entry: AiTaskRegistration): void {
  aiTaskRegistry.register(entry);
}
