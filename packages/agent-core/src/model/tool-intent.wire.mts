/** One-time generated Serde boundary from packages/agent-core/src/model/tool_intent.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface StoredIntent {
  readonly "callId": string;
  readonly "name": string;
  readonly "namespace": (string | null);
  readonly "arguments": (JsonValue | null);
  readonly "rawArgumentsJson": (string | null);
}

export const StoredIntentSerde = defineSerde<StoredIntent>({kind:'struct',denyUnknown:false,fields:{
  "callId": {shape: {kind: 'string'}},
  "name": {shape: {kind: 'string'}},
  "namespace": {shape: {kind: 'option', item: {kind: 'string'}}, default: null},
  "arguments": {shape: {kind: 'option', item: {kind: 'json'}}, default: null},
  "rawArgumentsJson": {shape: {kind: 'option', item: {kind: 'string'}}, default: null}
}});
