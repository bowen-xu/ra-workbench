// Shared AI generation response contracts.
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';

export type { ProviderImage, ProviderInput, ProviderMessage, ProviderMessageRole } from '@research-assistant/workbench-backend-sdk/generation/provider';

export interface TextGenerationResponse {
  readonly content: string;
  readonly inputTokens: bigint | null;
  readonly outputTokens: bigint | null;
}

export interface VisionGenerationResponse extends TextGenerationResponse {
  readonly contextWindowTokens: bigint | null;
  readonly contextWindowSource: string | null;
  readonly rawResponse: JsonValue;
}
