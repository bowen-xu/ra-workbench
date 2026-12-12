// Port of model/types.rs at Workbench c54f796. Platform I/O stays behind the original transport.
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { ModelIdentity, AssistantMessagePhase, ReasoningSummaryIndex } from '../protocol/index.mts';
import type { CompactionKind, CompactionStrategy } from '../context/compaction-strategy.mts';
import type { ContextCheckpoint } from '../context/checkpoint.mts';
import { validateContextCheckpoint } from '../context/checkpoint.mts';
import type { ContextAccounting } from '../context/accounting.mts';
import type { TokenBudgetPolicy } from '../context/token-budget.mts';
import type { ToolOutputPolicy } from './tool-output.mts';
import { isNilUuid, rustTrim, utf8Length } from '../primitives.mts';
import { validateCapturedHistory, validateCompletedModelItem, hasToolCalls, toolCallIdentities, argumentsJson } from './completed.mts';

export type { ToolCall, ToolCallIntent, CapturedHistoryRef, CapturedTurnRef, AssistantMessage, ModelOutputItem, CompletedModelItem } from './types.wire.mts';
import type { ToolCall, CapturedHistoryRef, CompletedModelItem, ModelOutputItem, ToolCallIntent } from './types.wire.mts';

export type ContentPart = {
  readonly kind: 'text';
  readonly text: string;
} | {
  readonly kind: 'image';
  readonly mediaType: string;
  readonly bytes: Uint8Array;
};
export type ModelMessage = {
  readonly kind: 'system' | 'developer';
  readonly text: string;
} | {
  readonly kind: 'canonicalOutput';
  readonly item: CompletedModelItem;
} | {
  readonly kind: 'user';
  readonly content: readonly ContentPart[];
  readonly sourceItemId: string | null;
} | {
  readonly kind: 'assistant';
  readonly content: readonly ContentPart[];
  readonly toolCalls: readonly ToolCall[];
  readonly phase: AssistantMessagePhase | null;
} | {
  readonly kind: 'toolResult';
  readonly callId: string;
  readonly content: string;
  readonly isError: boolean;
};

export interface ToolDefinition {
  readonly name: string;
  readonly namespace: string | null;
  readonly description: string;
  readonly parameters: JsonValue;
}

export type WebSearchMode = 'live' | 'cached' | 'disabled';

export interface ModelRequest {
  readonly requestId: string;
  readonly model: ModelIdentity;
  readonly messages: readonly ModelMessage[];
  readonly tools: readonly ToolDefinition[];
  readonly maxOutputTokens: number;
  readonly parallelToolCalls: boolean;
  readonly reasoningEffort: string | null;
  readonly capturedHistory: CapturedHistoryRef | null;
  readonly webSearch?: WebSearchMode;
}

export interface ModelCapabilities {
  readonly vision: boolean;
  readonly tools: boolean;
  readonly parallelTools: boolean;
  readonly reasoningEfforts: readonly string[];
}

export interface ModelUsage {
  readonly inputTokens: bigint | null;
  readonly outputTokens: bigint | null;
}
export type FinishReason = 'stop' | 'toolCalls' | 'length' | 'filtered';
export type ModelOutputItemId = {
  readonly kind: 'message' | 'reasoningSummary' | 'toolCall';
  readonly id: string;
};

export interface ModelResponse {
  readonly responseId: string;
  readonly actualModel: ModelIdentity;
  readonly actualModelObserved: boolean;
  readonly text: string;
  readonly output: readonly ModelOutputItem[];
  readonly toolCalls: readonly ToolCallIntent[];
  readonly usage: ModelUsage;
  readonly endTurn: boolean | null;
}
export type ModelStreamEvent = {
  readonly kind: 'startedWithoutModel';
  readonly responseId: string;
} | {
  readonly kind: 'started';
  readonly responseId: string;
  readonly actualModel: ModelIdentity;
} | {
  readonly kind: 'modelIdentityObserved';
  readonly model: ModelIdentity;
} | {
  readonly kind: 'textDelta';
  readonly text: string;
} | {
  readonly kind: 'assistantMessageStarted' | 'assistantMessageCompleted';
  readonly itemId: string;
  readonly phase: AssistantMessagePhase | null;
} | {
  readonly kind: 'assistantTextDelta';
  readonly itemId: string;
  readonly text: string;
} | {
  readonly kind: 'reasoningSummaryStarted';
  readonly itemId: string;
} | {
  readonly kind: 'reasoningSummaryPartAdded';
  readonly itemId: string;
  readonly summaryIndex: ReasoningSummaryIndex;
} | {
  readonly kind: 'reasoningSummaryDelta';
  readonly itemId: string;
  readonly summaryIndex: ReasoningSummaryIndex;
  readonly text: string;
} | {
  readonly kind: 'outputItemDone';
  readonly item: CompletedModelItem;
} | {
  readonly kind: 'outputOrder';
  readonly items: readonly ModelOutputItemId[];
} | {
  readonly kind: 'toolCallStarted';
  readonly callId: string;
  readonly name: string;
} | {
  readonly kind: 'toolArgumentsDelta';
  readonly callId: string;
  readonly delta: string;
} | {
  readonly kind: 'toolCallCompleted';
  readonly callId: string;
} | {
  readonly kind: 'usage';
  readonly usage: ModelUsage;
} | {
  readonly kind: 'completed';
  readonly reason: FinishReason;
  readonly endTurn: boolean | null;
};

export interface ContextPersistenceDiagnostic {
  readonly conversation_id: string;
  readonly phase: string;
  readonly safe_cause: string;
  readonly sqlite_extended_code: number | null;
}

export function contextPersistenceDiagnosticText(value: ContextPersistenceDiagnostic): string {
  return `context_persistence_failure: conversation=${value.conversation_id} phase=${value.phase} cause=${value.safe_cause}`
    + (value.sqlite_extended_code === null ? '' : ` sqlite_extended_code=${value.sqlite_extended_code}`);
}
const MESSAGES = {
  Authentication: 'model authentication required',
  UnsupportedCapability: 'model capability unavailable',
  UnsupportedResponseType: 'unsupported model response type',
  InvalidRequest: 'invalid model request',
  ProviderRejected: 'model provider rejected the request',
  RateLimited: 'model rate limited',
  ContextWindowExceeded: 'model context window exceeded',
  UsageLimitReached: 'model usage limit reached',
  ServerOverloaded: 'model server overloaded',
  InternalServerError: 'model server internal error',
  Unavailable: 'model temporarily unavailable',
  Persistence: 'agent context persistence unavailable',
  TimedOut: 'model request timed out',
  ConnectionFailed: 'model connection failed',
  ResponseReadFailed: 'model response read failed',
  Canceled: 'model request canceled',
  InvalidStream: 'invalid model response stream',
  IncompleteStream: 'model response ended before completion',
  Truncated: 'model output was truncated',
  Filtered: 'model output was filtered',
  BudgetExceeded: 'model response exceeded its budget',
} as const;
export type ModelErrorCode = keyof typeof MESSAGES | 'HttpAuthentication' | 'UnexpectedStatus' | 'HttpRateLimited' | 'PersistenceDiagnostic';

export class ModelError extends Error {
  readonly code: ModelErrorCode;
  readonly status: number | undefined;
  readonly diagnostic: ContextPersistenceDiagnostic | undefined;
  constructor(code: ModelErrorCode, detail?: number | ContextPersistenceDiagnostic) {
    const status = typeof detail === 'number' ? detail : undefined;
    const diagnostic = typeof detail === 'object' ? detail : undefined;
    const message = code === 'HttpAuthentication' ? `model authentication rejected with HTTP ${status}`
      : code === 'UnexpectedStatus' ? `unexpected model HTTP status ${status}`
        : code === 'HttpRateLimited' ? `model rate limited with HTTP ${status}`
          : code === 'PersistenceDiagnostic' && diagnostic !== undefined ? contextPersistenceDiagnosticText(diagnostic)
            : MESSAGES[code as keyof typeof MESSAGES];
    super(message);
    this.name = 'ModelError';
    this.code = code;
    this.status = status;
    this.diagnostic = diagnostic;
  }
}
export type ModelFuture<T> = Promise<T>;

export interface ModelStream extends AsyncDisposable {
  next(signal?: AbortSignal): Promise<ModelStreamEvent | null>;
}
/** Original trait defaults. Concrete hosts still own transport cancellation and all I/O. */
export abstract class ModelTransport {
  async prepareContextPolicy(signal?: AbortSignal): Promise<void> {
    checkModelSignal(signal);
  }
  async preTurnCompaction(_previousTurn: string, _previousModel: ModelIdentity, _activeTokens: bigint | null, signal?: AbortSignal): Promise<CompactionStrategy | null> {
    checkModelSignal(signal);
    return null;
  }
  abstract capabilities(): ModelCapabilities;
  supportsNamespaceTools(): boolean {
    return false;
  }
  toolOutputPolicy(): ToolOutputPolicy | null {
    return null;
  }
  toolOutputHistoryPrepared(): boolean {
    return false;
  }
  async authorizeRequest(_request: ModelRequest, signal?: AbortSignal): Promise<void> {
    checkModelSignal(signal);
  }
  preparedCompactionStrategy(): CompactionStrategy | null {
    return null;
  }
  supportsCompactionKind(kind: CompactionKind): boolean {
    return kind === 'text_summary';
  }
  tokenBudgetPolicy(): TokenBudgetPolicy | null {
    return null;
  }
  contextAccounting(): ContextAccounting | null {
    return null;
  }
  async validateCompactionWindow(checkpoint: ContextCheckpoint, request: ModelRequest, signal?: AbortSignal): Promise<void> {
    checkModelSignal(signal);
    if (!['text_summary', 'reset_window'].includes(checkpoint.output.kind) || checkpoint.credential_scope_id !== null) {
      throw new ModelError('UnsupportedCapability');
    }
    try {
      validateContextCheckpoint(checkpoint, (1n << 64n) - 1n);
    } catch {
      throw new ModelError('InvalidRequest');
    }
    validateModelRequest(request, this.capabilities());
  }
  abstract start(request: ModelRequest, signal?: AbortSignal): Promise<ModelStream>;
  startTextCompaction(request: ModelRequest, signal?: AbortSignal): Promise<ModelStream> {
    checkModelSignal(signal);
    return this.start(request, signal);
  }
}

export function validateModelRequest(request: ModelRequest, capabilities: ModelCapabilities): void {
  if (request.capturedHistory !== null) {
    validateCapturedHistory(request.capturedHistory);
  }
  if (request.maxOutputTokens === 0 || request.messages.length === 0
    || rustTrim(request.model.modelId) === '' || rustTrim(request.model.providerId) === '') {
    throw new ModelError('InvalidRequest');
  }
  if (request.tools.length > 0 && !capabilities.tools || request.parallelToolCalls && !capabilities.parallelTools) {
    throw new ModelError('UnsupportedCapability');
  }
  const effort = request.reasoningEffort;
  if (effort !== null) {
    if (effort === '' || utf8Length(effort) > 1024n || rustTrim(effort) !== effort || effort.includes('\0')) {
      throw new ModelError('InvalidRequest');
    }
    if (!capabilities.reasoningEfforts.includes(effort)) {
      throw new ModelError('UnsupportedCapability');
    }
  }
  const names = new Set<string>();
  for (const tool of request.tools) {
    const key = JSON.stringify([tool.namespace, tool.name]);
    if (rustTrim(tool.name) === '' || tool.parameters === null || typeof tool.parameters !== 'object'
      || Array.isArray(tool.parameters) || names.has(key)) {
      throw new ModelError('InvalidRequest');
    }
    names.add(key);
  }
  const pending = new Set<string>(), used = new Set<string>();
  for (const message of request.messages) {
    if (message.kind === 'user' || message.kind === 'assistant') {
      for (const part of message.content) {
        if (part.kind !== 'image')
          continue;
        if (!capabilities.vision)
          throw new ModelError('UnsupportedCapability');
        if (part.bytes.length === 0 || !['image/png', 'image/jpeg', 'image/webp'].includes(part.mediaType)) {
          throw new ModelError('InvalidRequest');
        }
      }
    }
    if (message.kind === 'user' && message.sourceItemId !== null && isNilUuid(message.sourceItemId)) {
      throw new ModelError('InvalidRequest');
    }
    if (message.kind === 'toolResult') {
      if (!pending.delete(message.callId))
        throw new ModelError('InvalidRequest');
      continue;
    }
    if (pending.size !== 0 && message.kind !== 'assistant' && message.kind !== 'canonicalOutput') {
      throw new ModelError('InvalidRequest');
    }
    if (message.kind === 'canonicalOutput') {
      try {
        validateCompletedModelItem(message.item);
      } catch {
        throw new ModelError('InvalidRequest');
      }
    }
    if (hasToolCalls(message) && !capabilities.tools) {
      throw new ModelError('UnsupportedCapability');
    }
    if (message.kind === 'assistant') {
      try {
        for (const call of message.toolCalls)
          argumentsJson(call);
      } catch {
        throw new ModelError('InvalidRequest');
      }
    }
    for (const [id, name] of toolCallIdentities(message)) {
      if (id === '' || name === '' || used.has(id)) {
        throw new ModelError('InvalidRequest');
      }
      used.add(id);
      pending.add(id);
    }
  }
  if (pending.size !== 0)
    throw new ModelError('InvalidRequest');
}
/** Original immediate defaults have no pending work to abandon. */
export function checkModelSignal(signal?: AbortSignal): void {
  if (signal?.aborted)
    throw new ModelError('Canceled');
}
