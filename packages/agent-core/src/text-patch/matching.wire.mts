/** One-time generated Serde boundary from packages/agent-core/src/text_patch/matching.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface TextEdit {
  readonly "start": bigint;
  readonly "end": bigint;
  readonly "replacement": string;
}

export const TextEditSerde = defineSerde<TextEdit>({kind:'struct',denyUnknown:false,fields:{
  "start": {shape: {kind: 'usize'}},
  "end": {shape: {kind: 'usize'}},
  "replacement": {shape: {kind: 'string'}}
}});
