/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/ai/llm_configuration.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface ProviderCatalog {
  readonly "schemaVersion": number;
  readonly "providers": readonly (ProviderCatalogEntry)[];
}

export const ProviderCatalogSerde = defineSerde<ProviderCatalog>({kind:'struct',denyUnknown:true,fields:{
  "schemaVersion": {shape: {kind: 'u32'}},
  "providers": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => ProviderCatalogEntrySerde.shape}}}
}});

export interface ProviderCatalogEntry {
  readonly "id": string;
  readonly "displayName": string;
  readonly "authMode": string;
  readonly "protocol": string;
  readonly "defaultBaseUrls": readonly (string)[];
  readonly "modelKinds": readonly (string)[];
}

export const ProviderCatalogEntrySerde = defineSerde<ProviderCatalogEntry>({kind:'struct',denyUnknown:true,fields:{
  "id": {shape: {kind: 'string'}},
  "displayName": {shape: {kind: 'string'}},
  "authMode": {shape: {kind: 'string'}},
  "protocol": {shape: {kind: 'string'}},
  "defaultBaseUrls": {shape: {kind: 'array', item: {kind: 'string'}}},
  "modelKinds": {shape: {kind: 'array', item: {kind: 'string'}}}
}});

export interface ModelsResponse {
  readonly "data": readonly (ModelEntry)[];
}

export const ModelsResponseSerde = defineSerde<ModelsResponse>({kind:'struct',denyUnknown:false,fields:{
  "data": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => ModelEntrySerde.shape}}}
}});

export interface ModelEntry {
  readonly "id": string;
}

export const ModelEntrySerde = defineSerde<ModelEntry>({kind:'struct',denyUnknown:false,fields:{
  "id": {shape: {kind: 'string'}}
}});

export interface GeminiNativeModelEntry {
  readonly "name": string;
  readonly "displayName": (string | null);
  readonly "description": (string | null);
  readonly "inputTokenLimit": (bigint | null);
  readonly "outputTokenLimit": (bigint | null);
  readonly "supportedGenerationMethods": (readonly string[] | null);
  readonly "thinking": (boolean | null);
}

export const GeminiNativeModelEntrySerde = defineSerde<GeminiNativeModelEntry>({kind:'struct',denyUnknown:false,fields:{
  "name": {shape: {kind: 'string'}},
  "displayName": {shape: {kind: 'option', item: {kind: 'string'}}, default: null},
  "description": {shape: {kind: 'option', item: {kind: 'string'}}, default: null},
  "inputTokenLimit": {shape: {kind: 'option', item: {kind: 'i64'}}, default: null},
  "outputTokenLimit": {shape: {kind: 'option', item: {kind: 'i64'}}, default: null},
  "supportedGenerationMethods": {shape: {kind: 'option', item: {kind: 'array', item: {kind: 'string'}}}, default: null},
  "thinking": {shape: {kind: 'option', item: {kind: 'bool'}}, default: null},
}});

export interface GeminiNativeModelsResponse {
  readonly "models": readonly (GeminiNativeModelEntry)[];
  readonly "nextPageToken": (string | null);
}

export const GeminiNativeModelsResponseSerde = defineSerde<GeminiNativeModelsResponse>({kind:'struct',denyUnknown:false,fields:{
  "models": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => GeminiNativeModelEntrySerde.shape}}},
  "nextPageToken": {shape: {kind: 'option', item: {kind: 'string'}}, default: null},
}});
