/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/ai/provider/deepseek.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface DeepSeekRequest {
  readonly "model": string;
  readonly "messages": readonly (DeepSeekMessage)[];
  readonly "thinking": DeepSeekThinking;
  readonly "max_tokens": number;
  readonly "response_format": DeepSeekResponseFormat;
  readonly "stream": boolean;
}

export const DeepSeekRequestSerde = defineSerde<DeepSeekRequest>({kind:'struct',denyUnknown:false,fields:{
  "model": {shape: {kind: 'string'}},
  "messages": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => DeepSeekMessageSerde.shape}}},
  "thinking": {shape: {kind: 'ref', resolve: () => DeepSeekThinkingSerde.shape}},
  "max_tokens": {shape: {kind: 'u32'}},
  "response_format": {shape: {kind: 'ref', resolve: () => DeepSeekResponseFormatSerde.shape}},
  "stream": {shape: {kind: 'bool'}}
}});

export interface DeepSeekMessage {
  readonly "role": string;
  readonly "content": string;
}

export const DeepSeekMessageSerde = defineSerde<DeepSeekMessage>({kind:'struct',denyUnknown:false,fields:{
  "role": {shape: {kind: 'string'}},
  "content": {shape: {kind: 'string'}}
}});

export interface DeepSeekThinking {
  readonly "type": string;
}

export const DeepSeekThinkingSerde = defineSerde<DeepSeekThinking>({kind:'struct',denyUnknown:false,fields:{
  "type": {shape: {kind: 'string'}}
}});

export interface DeepSeekResponseFormat {
  readonly "type": string;
}

export const DeepSeekResponseFormatSerde = defineSerde<DeepSeekResponseFormat>({kind:'struct',denyUnknown:false,fields:{
  "type": {shape: {kind: 'string'}}
}});

export interface DeepSeekResponse {
  readonly "model": string;
  readonly "choices": readonly (DeepSeekChoice)[];
  readonly "usage": (DeepSeekUsage | null);
}

export const DeepSeekResponseSerde = defineSerde<DeepSeekResponse>({kind:'struct',denyUnknown:false,fields:{
  "model": {shape: {kind: 'string'}},
  "choices": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => DeepSeekChoiceSerde.shape}}},
  "usage": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => DeepSeekUsageSerde.shape}}}
}});

export interface DeepSeekChoice {
  readonly "finish_reason": string;
  readonly "message": DeepSeekResponseMessage;
}

export const DeepSeekChoiceSerde = defineSerde<DeepSeekChoice>({kind:'struct',denyUnknown:false,fields:{
  "finish_reason": {shape: {kind: 'string'}},
  "message": {shape: {kind: 'ref', resolve: () => DeepSeekResponseMessageSerde.shape}}
}});

export interface DeepSeekResponseMessage {
  readonly "content": (string | null);
  readonly "tool_calls": (readonly (JsonValue)[] | null);
}

export const DeepSeekResponseMessageSerde = defineSerde<DeepSeekResponseMessage>({kind:'struct',denyUnknown:false,fields:{
  "content": {shape: {kind: 'option', item: {kind: 'string'}}},
  "tool_calls": {shape: {kind: 'option', item: {kind: 'array', item: {kind: 'json'}}}}
}});

export interface DeepSeekUsage {
  readonly "prompt_tokens": (bigint | null);
  readonly "completion_tokens": (bigint | null);
  readonly "prompt_cache_hit_tokens": (bigint | null);
  readonly "prompt_cache_miss_tokens": (bigint | null);
}

export const DeepSeekUsageSerde = defineSerde<DeepSeekUsage>({kind:'struct',denyUnknown:false,fields:{
  "prompt_tokens": {shape: {kind: 'option', item: {kind: 'u64'}}},
  "completion_tokens": {shape: {kind: 'option', item: {kind: 'u64'}}},
  "prompt_cache_hit_tokens": {shape: {kind: 'option', item: {kind: 'u64'}}},
  "prompt_cache_miss_tokens": {shape: {kind: 'option', item: {kind: 'u64'}}}
}});
