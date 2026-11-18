/** One-time generated Serde boundary from packages/agent-core/src/model/reasoning.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import {type ReasoningSummaryPart, ReasoningSummaryPartSerde} from "../protocol/reasoning.wire.mts";

export interface ReasoningSummary {
  readonly "itemId": string;
  readonly "text": string;
  readonly "parts": readonly (ReasoningSummaryPart)[];
}

export const ReasoningSummarySerde = defineSerde<ReasoningSummary>({kind:'struct',denyUnknown:false,fields:{
  "itemId": {shape: {kind: 'string'}},
  "text": {shape: {kind: 'string'}},
  "parts": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => ReasoningSummaryPartSerde.shape}}}
}});
