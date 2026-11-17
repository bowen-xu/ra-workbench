/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/ai/codex_model_catalog/model.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface CatalogModel {
  readonly "slug": string;
  readonly "display_name": string;
  readonly "description": string;
  readonly "visibility": string;
  readonly "priority": bigint;
  readonly "default_reasoning_level": (string | null);
  readonly "supported_reasoning_levels": readonly (Effort)[];
  readonly "service_tiers": readonly (ServiceTier)[];
  readonly "input_modalities": readonly (string)[];
  readonly "context_window": (bigint | null);
  readonly "max_context_window": (bigint | null);
  readonly "auto_compact_token_limit": (bigint | null);
  readonly "truncation_policy": (TruncationPolicy | null);
  readonly "effective_context_window_percent": number;
}

export const CatalogModelSerde = defineSerde<CatalogModel>({kind:'struct',denyUnknown:false,fields:{
  "slug": {shape: {kind: 'string'}},
  "display_name": {shape: {kind: 'string'}},
  "description": {shape: {kind: 'string'}, default: ''},
  "visibility": {shape: {kind: 'string'}},
  "priority": {shape: {kind: 'i64'}, default: 0n},
  "default_reasoning_level": {shape: {kind: 'option', item: {kind: 'string'}}, default: null},
  "supported_reasoning_levels": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => EffortSerde.shape}}, default: []},
  "service_tiers": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => ServiceTierSerde.shape}}, default: []},
  "input_modalities": {shape: {kind: 'array', item: {kind: 'string'}}, default: []},
  "context_window": {shape: {kind: 'option', item: {kind: 'u64'}}, default: null},
  "max_context_window": {shape: {kind: 'option', item: {kind: 'u64'}}, default: null},
  "auto_compact_token_limit": {shape: {kind: 'option', item: {kind: 'u64'}}, default: null},
  "truncation_policy": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => TruncationPolicySerde.shape}}, skipNone: true, default: null},
  "effective_context_window_percent": {shape: {kind: 'u8'}, default: 0}
}});

export interface TruncationPolicy {
  readonly "mode": TruncationMode;
  readonly "limit": bigint;
}

export const TruncationPolicySerde = defineSerde<TruncationPolicy>({kind:'struct',denyUnknown:false,fields:{
  "mode": {shape: {kind: 'ref', resolve: () => TruncationModeSerde.shape}},
  "limit": {shape: {kind: 'i64'}}
}});

export type TruncationMode =
  "bytes"
  | "tokens";

export const TruncationModeSerde = defineSerde<TruncationMode>({kind:'enum',variants:[
{name:"bytes",shape:{kind:'unit'},unit:true},
{name:"tokens",shape:{kind:'unit'},unit:true}
]});

export interface Effort {
  readonly "effort": string;
}

export const EffortSerde = defineSerde<Effort>({kind:'struct',denyUnknown:false,fields:{
  "effort": {shape: {kind: 'string'}}
}});

export interface ServiceTier {
  readonly "id": string;
}

export const ServiceTierSerde = defineSerde<ServiceTier>({kind:'struct',denyUnknown:false,fields:{
  "id": {shape: {kind: 'string'}}
}});

export interface ContextOverride {
  readonly "contextWindowTokens": (bigint | null);
  readonly "autoCompactTokenLimit": (bigint | null);
}

export const ContextOverrideSerde = defineSerde<ContextOverride>({kind:'struct',denyUnknown:true,fields:{
  "contextWindowTokens": {shape: {kind: 'option', item: {kind: 'u64'}}},
  "autoCompactTokenLimit": {shape: {kind: 'option', item: {kind: 'u64'}}}
}});

export interface Overrides {
  readonly "schemaVersion": number;
  readonly "models": Readonly<Record<string, ContextOverride>>;
}

export const OverridesSerde = defineSerde<Overrides>({kind:'struct',denyUnknown:true,fields:{
  "schemaVersion": {shape: {kind: 'u8'}},
  "models": {shape: {kind: 'map', item: {kind: 'ref', resolve: () => ContextOverrideSerde.shape}}}
}});
