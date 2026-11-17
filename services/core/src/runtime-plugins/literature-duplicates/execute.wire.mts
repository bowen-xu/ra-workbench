/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_duplicates/execute.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export type DecisionSqlState =
  {readonly "state": "notDispatched"}
  | {readonly "state": "returned"; readonly "affectedRows": bigint; readonly "observedAutocommit": boolean}
  | {readonly "state": "failed"; readonly "observedAutocommit": boolean}
  | {readonly "state": "unknown"};

export const DecisionSqlStateSerde = defineSerde<DecisionSqlState>({kind:'enum',tag:"state",variants:[
{name:"notDispatched",shape:{kind:'unit'},unit:true},
{name:"returned",shape:{kind:'struct',denyUnknown:false,fields:{
  "affectedRows": {shape: {kind: 'u64'}},
  "observedAutocommit": {shape: {kind: 'bool'}}
}}},
{name:"failed",shape:{kind:'struct',denyUnknown:false,fields:{
  "observedAutocommit": {shape: {kind: 'bool'}}
}}},
{name:"unknown",shape:{kind:'unit'},unit:true}
]});
