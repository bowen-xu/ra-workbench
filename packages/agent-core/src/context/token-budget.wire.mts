/** One-time generated Serde boundary from packages/agent-core/src/context/token_budget.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface TokenBudgetSettings {
  readonly "reminder_threshold_tokens": (bigint | null);
  readonly "reminder_message_template": string;
  readonly "guidance_message": (string | null);
  readonly "auto_compact_fallback_prompt": (string | null);
  readonly "auto_compact_fallback_buffer_tokens": (bigint | null);
}

export const TokenBudgetSettingsSerde = defineSerde<TokenBudgetSettings>({kind:'struct',denyUnknown:true,fields:{
  "reminder_threshold_tokens": {shape: {kind: 'option', item: {kind: 'u64'}}},
  "reminder_message_template": {shape: {kind: 'string'}},
  "guidance_message": {shape: {kind: 'option', item: {kind: 'string'}}},
  "auto_compact_fallback_prompt": {shape: {kind: 'option', item: {kind: 'string'}}},
  "auto_compact_fallback_buffer_tokens": {shape: {kind: 'option', item: {kind: 'u64'}}}
}});

export interface TokenBudgetStatus {
  readonly "active_context_tokens": (bigint | null);
  readonly "auto_compact_scope_tokens": (bigint | null);
  readonly "auto_compact_scope_limit": (bigint | null);
  readonly "full_context_window_limit": (bigint | null);
  readonly "base_window_tokens_remaining": (bigint | null);
  readonly "full_context_window_limit_reached": boolean;
  readonly "token_limit_reached": boolean;
}

export const TokenBudgetStatusSerde = defineSerde<TokenBudgetStatus>({kind:'struct',denyUnknown:false,fields:{
  "active_context_tokens": {shape: {kind: 'option', item: {kind: 'u64'}}},
  "auto_compact_scope_tokens": {shape: {kind: 'option', item: {kind: 'u64'}}},
  "auto_compact_scope_limit": {shape: {kind: 'option', item: {kind: 'u64'}}},
  "full_context_window_limit": {shape: {kind: 'option', item: {kind: 'u64'}}},
  "base_window_tokens_remaining": {shape: {kind: 'option', item: {kind: 'u64'}}},
  "full_context_window_limit_reached": {shape: {kind: 'bool'}},
  "token_limit_reached": {shape: {kind: 'bool'}}
}});
