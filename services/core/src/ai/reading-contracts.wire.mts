/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/ai/reading_contracts.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface LlmModelSelection {
  readonly "providerId": string;
  readonly "modelId": string;
  readonly "reasoningEffort": (string | null);
}

export const LlmModelSelectionSerde = defineSerde<LlmModelSelection>({kind:'struct',denyUnknown:false,fields:{
  "providerId": {shape: {kind: 'string'}},
  "modelId": {shape: {kind: 'string'}},
  "reasoningEffort": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true}
}});
