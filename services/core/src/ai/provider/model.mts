// Original core/ai/provider/model.rs, Workbench c54f796.
import type { ModelError } from '@research-assistant/agent-core/model';

export * from './model.wire.mts';
import type { ProviderUsage } from './model.wire.mts';

export type GenerationRole = 'system' | 'user';

export interface GenerationMessage {
  readonly role: GenerationRole;
  readonly content: string;
}
export type ThinkingMode = 'disabled' | 'enabled';
export type GenerationResponseFormat = 'jsonObject';

export interface GenerationRequest {
  readonly modelId: string;
  readonly messages: readonly GenerationMessage[];
  readonly maxOutputTokens: number;
  readonly thinkingMode: ThinkingMode;
  readonly responseFormat: GenerationResponseFormat;
  readonly timeoutMs: bigint;
}

export interface EmbeddingRequest {
  readonly modelId: string;
  readonly inputs: readonly string[];
  readonly dimension: bigint;
  readonly timeoutMs: bigint;
}

export interface GenerationResponse {
  readonly modelId: string;
  readonly content: string;
  readonly usage: ProviderUsage;
}

export interface EmbeddingResponse {
  readonly modelId: string;
  readonly vectors: readonly (readonly number[])[];
  readonly usage: ProviderUsage;
}
export type ProviderErrorKind = 'Authentication' | 'InsufficientBalance' | 'InvalidRequest' | 'RateLimited' | 'TemporaryUnavailable' | 'Timeout' | 'Canceled' | 'InvalidResponse' | 'TruncatedOutput' | 'ContentFiltered' | 'ForbiddenToolCall';
const CODES: Record<ProviderErrorKind, string> = {
  Authentication: 'authentication',
  InsufficientBalance: 'insufficient_balance',
  InvalidRequest: 'invalid_request',
  RateLimited: 'rate_limited',
  TemporaryUnavailable: 'temporary_unavailable',
  Timeout: 'timeout',
  Canceled: 'canceled',
  InvalidResponse: 'invalid_response',
  TruncatedOutput: 'truncated_output',
  ContentFiltered: 'content_filtered',
  ForbiddenToolCall: 'forbidden_tool_call',
};
export const ProviderErrorKind = {
  code(kind: ProviderErrorKind): string {
    return CODES[kind];
  },
  isRetryable(kind: ProviderErrorKind): boolean {
    return kind === 'RateLimited' || kind === 'TemporaryUnavailable' || kind === 'Timeout';
  },
};

export class ProviderError extends Error {
  constructor(readonly kind: ProviderErrorKind, readonly retryAfterMs: bigint | null = null, readonly modelError: ModelError | null = null) {
    super(CODES[kind]);
    this.name = 'ProviderError';
  }
  static new(kind: ProviderErrorKind): ProviderError {
    return new ProviderError(kind);
  }
  static withRetryAfter(kind: ProviderErrorKind, retryAfterMs: bigint | null): ProviderError {
    return new ProviderError(kind, retryAfterMs);
  }
  code(): string {
    return CODES[this.kind];
  }
}
