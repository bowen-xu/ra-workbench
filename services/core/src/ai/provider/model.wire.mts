/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/ai/provider/model.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface ProviderCapabilities {
  readonly "providerId": string;
  readonly "providerKind": string;
  readonly "isCloud": boolean;
  readonly "supportsStructuredOutput": boolean;
  readonly "supportsStreaming": boolean;
  readonly "supportsCancellation": boolean;
  readonly "supportsUsage": boolean;
  readonly "supportsVisionInput": boolean;
}

export const ProviderCapabilitiesSerde = defineSerde<ProviderCapabilities>({kind:'struct',denyUnknown:false,fields:{
  "providerId": {shape: {kind: 'string'}},
  "providerKind": {shape: {kind: 'string'}},
  "isCloud": {shape: {kind: 'bool'}},
  "supportsStructuredOutput": {shape: {kind: 'bool'}},
  "supportsStreaming": {shape: {kind: 'bool'}},
  "supportsCancellation": {shape: {kind: 'bool'}},
  "supportsUsage": {shape: {kind: 'bool'}},
  "supportsVisionInput": {shape: {kind: 'bool'}}
}});

export interface ProviderUsage {
  readonly "inputTokens": (bigint | null);
  readonly "outputTokens": (bigint | null);
  readonly "cacheHitTokens": (bigint | null);
  readonly "cacheMissTokens": (bigint | null);
}

export const ProviderUsageSerde = defineSerde<ProviderUsage>({kind:'struct',denyUnknown:false,fields:{
  "inputTokens": {shape: {kind: 'option', item: {kind: 'u64'}}},
  "outputTokens": {shape: {kind: 'option', item: {kind: 'u64'}}},
  "cacheHitTokens": {shape: {kind: 'option', item: {kind: 'u64'}}},
  "cacheMissTokens": {shape: {kind: 'option', item: {kind: 'u64'}}}
}});
