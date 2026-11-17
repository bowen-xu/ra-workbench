/** One-time generated Serde boundary from packages/agent-core/src/instructions.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export type InstructionDisposition =
  "included"
  | "truncated"
  | "empty"
  | "budgetExcluded";

export const InstructionDispositionSerde = defineSerde<InstructionDisposition>({kind:'enum',variants:[
{name:"included",shape:{kind:'unit'},unit:true},
{name:"truncated",shape:{kind:'unit'},unit:true},
{name:"empty",shape:{kind:'unit'},unit:true},
{name:"budgetExcluded",shape:{kind:'unit'},unit:true}
]});

export interface InstructionFragment {
  readonly "environmentId": string;
  readonly "scopeId": string;
  readonly "sourceId": string;
  readonly "revision": string;
  readonly "originalBytes": bigint;
  readonly "text": string;
  readonly "disposition": InstructionDisposition;
}

export const InstructionFragmentSerde = defineSerde<InstructionFragment>({kind:'struct',denyUnknown:true,fields:{
  "environmentId": {shape: {kind: 'string'}},
  "scopeId": {shape: {kind: 'string'}},
  "sourceId": {shape: {kind: 'string'}},
  "revision": {shape: {kind: 'string'}},
  "originalBytes": {shape: {kind: 'usize'}},
  "text": {shape: {kind: 'string'}},
  "disposition": {shape: {kind: 'ref', resolve: () => InstructionDispositionSerde.shape}}
}});
