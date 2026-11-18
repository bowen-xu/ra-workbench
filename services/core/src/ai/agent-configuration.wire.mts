/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/ai/agent_configuration.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import {type ModelIdentity, ModelIdentitySerde} from "../../../../packages/agent-core/src/protocol/event.wire.mts";
import {PreparedAuthentication, PreparedAuthenticationSerde} from "./agent-configuration.wire.mts";
import {ResolvedContextWindow, ResolvedContextWindowSerde} from "./model-metadata.wire.mts";
import {type TruncationPolicy, TruncationPolicySerde} from "./codex-model-catalog/model.wire.mts";
import {ModelCapabilities, ModelCapabilitiesSerde} from "../../../../packages/agent-core/src/model/types.wire.mts";

export interface PreparedAgentModel {
  readonly "model": ModelIdentity;
  readonly "reasoning_effort": (string | null);
  readonly "service_tier": (string | null);
  readonly "base_url": string;
  readonly "timeout": Duration;
  readonly "authentication": PreparedAuthentication;
  readonly "context_window": (ResolvedContextWindow | null);
  readonly "catalog_budget": (readonly [number, (bigint | null)] | null);
  readonly "catalog_truncation_policy": (TruncationPolicy | null);
  readonly "catalog_capabilities": (ModelCapabilities | null);
}

export const PreparedAgentModelSerde = defineSerde<PreparedAgentModel>({kind:'struct',denyUnknown:false,fields:{
  "model": {shape: {kind: 'ref', resolve: () => ModelIdentitySerde.shape}},
  "reasoning_effort": {shape: {kind: 'option', item: {kind: 'string'}}},
  "service_tier": {shape: {kind: 'option', item: {kind: 'string'}}},
  "base_url": {shape: {kind: 'string'}},
  "timeout": {shape: {kind: 'ref', resolve: () => DurationSerde.shape}},
  "authentication": {shape: {kind: 'ref', resolve: () => PreparedAuthenticationSerde.shape}},
  "context_window": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => ResolvedContextWindowSerde.shape}}},
  "catalog_budget": {shape: {kind: 'option', item: {kind: 'tuple', items: [{kind: 'u8'}, {kind: 'option', item: {kind: 'u64'}}]}}},
  "catalog_truncation_policy": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => TruncationPolicySerde.shape}}},
  "catalog_capabilities": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => ModelCapabilitiesSerde.shape}}}
}});
