/** One-time generated Serde boundary from packages/agent-core/src/runner/stop_output.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface Universal {
  readonly "continue": boolean;
  readonly "stopReason": (string | null);
  readonly "suppressOutput": boolean;
  readonly "systemMessage": (string | null);
}

export const UniversalSerde = defineSerde<Universal>({kind:'struct',denyUnknown:true,fields:{
  "continue": {shape: {kind: 'bool'}, default: true},
  "stopReason": {shape: {kind: 'option', item: {kind: 'string'}}, default: null},
  "suppressOutput": {shape: {kind: 'bool'}, default: false},
  "systemMessage": {shape: {kind: 'option', item: {kind: 'string'}}, default: null}
}});

export interface OutputWire {
  readonly "universal": Universal;
  readonly "decision": (BlockDecision | null);
  readonly "reason": (string | null);
}

export const OutputWireSerde = defineSerde<OutputWire>({kind:'struct',denyUnknown:true,fields:{
  "universal": {shape: {kind: 'ref', resolve: () => UniversalSerde.shape}, flatten: true},
  "decision": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => BlockDecisionSerde.shape}}, default: null},
  "reason": {shape: {kind: 'option', item: {kind: 'string'}}, default: null}
}});

export type BlockDecision =
  "block";

export const BlockDecisionSerde = defineSerde<BlockDecision>({kind:'enum',variants:[
{name:"block",shape:{kind:'unit'},unit:true}
]});
