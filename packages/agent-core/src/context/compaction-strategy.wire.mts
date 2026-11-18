/** One-time generated Serde boundary from packages/agent-core/src/context/compaction_strategy.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import {type ModelIdentity, ModelIdentitySerde} from "../protocol/event.wire.mts";

export type CompactionKind =
  "text_summary"
  | "remote_opaque"
  | "remote_window"
  | "reset_window";

export const CompactionKindSerde = defineSerde<CompactionKind>({kind:'enum',variants:[
{name:"text_summary",shape:{kind:'unit'},unit:true},
{name:"remote_opaque",shape:{kind:'unit'},unit:true},
{name:"remote_window",shape:{kind:'unit'},unit:true},
{name:"reset_window",shape:{kind:'unit'},unit:true}
]});

export type CompactionPhase =
  "manual"
  | "pre_turn"
  | "mid_turn";

export const CompactionPhaseSerde = defineSerde<CompactionPhase>({kind:'enum',variants:[
{name:"manual",shape:{kind:'unit'},unit:true},
{name:"pre_turn",shape:{kind:'unit'},unit:true},
{name:"mid_turn",shape:{kind:'unit'},unit:true}
]});

export interface CompactionBinding {
  readonly "model": ModelIdentity;
  readonly "strategy_id": string;
  readonly "state_schema": number;
  readonly "kind": CompactionKind;
}

export const CompactionBindingSerde = defineSerde<CompactionBinding>({kind:'struct',denyUnknown:false,fields:{
  "model": {shape: {kind: 'ref', resolve: () => ModelIdentitySerde.shape}},
  "strategy_id": {shape: {kind: 'string'}},
  "state_schema": {shape: {kind: 'u32'}},
  "kind": {shape: {kind: 'ref', resolve: () => CompactionKindSerde.shape}}
}});

export interface CompactionBudget {
  readonly "context_window_tokens": bigint;
  readonly "effective_percent": number;
  readonly "configured_trigger_tokens": (bigint | null);
  readonly "output_reserve_tokens": bigint;
}

export const CompactionBudgetSerde = defineSerde<CompactionBudget>({kind:'struct',denyUnknown:true,fields:{
  "context_window_tokens": {shape: {kind: 'u64'}},
  "effective_percent": {shape: {kind: 'u8'}},
  "configured_trigger_tokens": {shape: {kind: 'option', item: {kind: 'u64'}}},
  "output_reserve_tokens": {shape: {kind: 'u64'}}
}});

export type CompactionOutput =
  {readonly "kind": "text_summary"; readonly "value": string}
  | {readonly "kind": "remote_opaque"; readonly "value": JsonValue}
  | {readonly "kind": "remote_window"; readonly "value": readonly (JsonValue)[]}
  | {readonly "kind": "reset_window"};

export const CompactionOutputSerde = defineSerde<CompactionOutput>({kind:'enum',tag:"kind",content:"value",variants:[
{name:"text_summary",shape:{kind: 'string'}},
{name:"remote_opaque",shape:{kind: 'json'}},
{name:"remote_window",shape:{kind: 'array', item: {kind: 'json'}}},
{name:"reset_window",shape:{kind:'unit'},unit:true}
]});
