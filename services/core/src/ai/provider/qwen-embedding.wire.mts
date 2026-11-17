/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/ai/provider/qwen_embedding.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface QwenEmbeddingRequest {
  readonly "model": string;
  readonly "input": readonly string[];
  readonly "dimensions": bigint;
  readonly "encoding_format": string;
}

export const QwenEmbeddingRequestSerde = defineSerde<QwenEmbeddingRequest>({kind:'struct',denyUnknown:false,fields:{
  "model": {shape: {kind: 'string'}},
  "input": {shape: {kind: 'array', item: {kind: 'string'}}},
  "dimensions": {shape: {kind: 'usize'}},
  "encoding_format": {shape: {kind: 'string'}}
}});

export interface QwenEmbeddingResponse {
  readonly "model": string;
  readonly "data": readonly (QwenEmbeddingData)[];
  readonly "usage": (QwenEmbeddingUsage | null);
}

export const QwenEmbeddingResponseSerde = defineSerde<QwenEmbeddingResponse>({kind:'struct',denyUnknown:false,fields:{
  "model": {shape: {kind: 'string'}},
  "data": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => QwenEmbeddingDataSerde.shape}}},
  "usage": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => QwenEmbeddingUsageSerde.shape}}}
}});

export interface QwenEmbeddingData {
  readonly "index": bigint;
  readonly "embedding": readonly (number)[];
}

export const QwenEmbeddingDataSerde = defineSerde<QwenEmbeddingData>({kind:'struct',denyUnknown:false,fields:{
  "index": {shape: {kind: 'usize'}},
  "embedding": {shape: {kind: 'array', item: {kind: 'f32'}}}
}});

export interface QwenEmbeddingUsage {
  readonly "prompt_tokens": (bigint | null);
  readonly "total_tokens": (bigint | null);
}

export const QwenEmbeddingUsageSerde = defineSerde<QwenEmbeddingUsage>({kind:'struct',denyUnknown:false,fields:{
  "prompt_tokens": {shape: {kind: 'option', item: {kind: 'u64'}}},
  "total_tokens": {shape: {kind: 'option', item: {kind: 'u64'}}}
}});
