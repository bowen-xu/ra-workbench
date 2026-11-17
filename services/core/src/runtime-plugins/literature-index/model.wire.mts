/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_index/model.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface SemanticIndexCommandError {
  readonly "code": string;
  readonly "message": string;
}

export const SemanticIndexCommandErrorSerde = defineSerde<SemanticIndexCommandError>({kind:'struct',denyUnknown:false,fields:{
  "code": {shape: {kind: 'string'}},
  "message": {shape: {kind: 'string'}}
}});
