// Original runner.rs contracts/defaults, c54f796; Codex e363b08c, Apache-2.0, Copyright 2025 OpenAI.
import { ModelError, type ModelMessage, type ModelResponse, type ToolCall } from '../model/types.mts';
import type { StreamLimits } from '../model/stream.mts';
import type { EventPayload } from '../protocol/index.mts';
import type { CreateBoundConversation } from '../conversation/index.mts';
import { RunError } from './error.mts';

export type RunFuture<T> = Promise<T>;

export interface ToolOutput {
  readonly content: string;
  readonly is_error: boolean;
}
export type ToolNameResolution = 'registered' | 'notFound' | 'unspecified';
export const ToolNameResolution = {
  Registered: 'registered',
  NotFound: 'notFound',
  Unspecified: 'unspecified',
} as const;
/** Original default methods grant no execution permission. Leaf validate/execute stay abstract. */
export abstract class ToolExecutor {
  resolveName(_name: string): ToolNameResolution {
    return 'unspecified';
  }
  resolveQualifiedName(namespace: string | null, name: string): ToolNameResolution {
    return namespace === null ? this.resolveName(name) : 'notFound';
  }
  supportsParallel(_call: ToolCall): boolean {
    return false;
  }
  cancellationSafeToDrop(_call: ToolCall): boolean {
    return false;
  }
  async cancelPending(_call: ToolCall): Promise<void> { }
  async finalizationCall(): Promise<ToolCall | null> {
    return null;
  }
  async releaseForFinalization(): Promise<boolean> {
    return false;
  }
  abstract validate(call: ToolCall): void | Promise<void>;
  abstract authorizeAndExecute(call: ToolCall, signal?: AbortSignal): Promise<ToolOutput>;
  requiresResultReceipt(_call: ToolCall): boolean {
    return true;
  }
  childCreationIntent(_call: ToolCall): CreateBoundConversation | null {
    return null;
  }
  async resultCommitted(_call: ToolCall): Promise<void> { }
}

export interface TurnEventSink {
  emit(payload: EventPayload): Promise<void>;
}

export interface RunIdSource {
  nextId(): string;
}

export interface RetryWait {
  wait(delayMs: bigint, signal?: AbortSignal): Promise<void>;
}

export class NoRetryWait implements RetryWait {
  async wait(_delayMs: bigint, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted)
      throw RunError.fromModel(new ModelError('Canceled'));
  }
}
export abstract class TurnInputSource {
  abstract hasPending(turnId: string): Promise<boolean>;
  abstract hasPendingOrSeal(turnId: string): Promise<boolean>;
  async sealForStop(_turnId: string): Promise<void> {
    throw new RunError('EventSink');
  }
  abstract drain(turnId: string, finishIfEmpty: boolean): Promise<ModelMessage[]>;
}

export class NoAdditionalInput extends TurnInputSource {
  override async sealForStop(_turnId: string): Promise<void> { }
  async hasPending(_turnId: string): Promise<boolean> {
    return false;
  }
  async hasPendingOrSeal(_turnId: string): Promise<boolean> {
    return false;
  }
  async drain(_turnId: string, _finishIfEmpty: boolean): Promise<ModelMessage[]> {
    return [];
  }
}

export interface RunLimits {
  readonly model_calls: bigint | null;
  readonly tool_calls: bigint | null;
  readonly output_bytes: bigint | null;
  readonly tool_output_bytes: bigint;
  readonly response: StreamLimits;
}

export function withCallBudget(limits: RunLimits, modelCalls: bigint, toolCalls: bigint): RunLimits {
  return {
    ...limits,
    model_calls: limits.model_calls === null || limits.model_calls > modelCalls ? modelCalls : limits.model_calls,
    tool_calls: limits.tool_calls === null || limits.tool_calls > toolCalls ? toolCalls : limits.tool_calls,
  };
}

export interface TurnRunResult {
  readonly responses: readonly ModelResponse[];
  readonly messages: readonly ModelMessage[];
}
