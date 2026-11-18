/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_catalog/save/error.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import type {PluginDataError} from "../../../data-interface/plugin-resources.wire.mts";
import {PluginDataErrorSerde} from "../../../data-interface/plugin-resources.wire.mts";
import type {SafeDatabaseError} from "../../native/safe-database-error.wire.mts";
import {SafeDatabaseErrorSerde} from "../../native/safe-database-error.wire.mts";

export type SaveOutcome =
  {readonly "status": "notStarted"}
  | {readonly "status": "rolledBack"}
  | {readonly "status": "committed"; readonly "itemId": string}
  | {readonly "status": "unknown"};

export const SaveOutcomeSerde = defineSerde<SaveOutcome>({kind:'enum',tag:"status",variants:[
{name:"notStarted",shape:{kind:'unit'},unit:true},
{name:"rolledBack",shape:{kind:'unit'},unit:true},
{name:"committed",shape:{kind:'struct',denyUnknown:false,fields:{
  "itemId": {shape: {kind: 'string'}}
}}},
{name:"unknown",shape:{kind:'unit'},unit:true}
]});

export type SaveCause =
  {readonly "kind": "data"; readonly "diagnostic": PluginDataError}
  | {readonly "kind": "database"; readonly "diagnostic": SafeDatabaseError};

export const SaveCauseSerde = defineSerde<SaveCause>({kind:'enum',tag:"kind",content:"diagnostic",variants:[
{name:"data",shape:{kind: 'ref', resolve: () => PluginDataErrorSerde.shape}},
{name:"database",shape:{kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}
]});

export interface SaveFailure {
  readonly "cause": SaveCause;
  readonly "outcome": SaveOutcome;
  readonly "rollbackError": (SafeDatabaseError | null);
}

export const SaveFailureSerde = defineSerde<SaveFailure>({kind:'struct',denyUnknown:false,fields:{
  "cause": {shape: {kind: 'ref', resolve: () => SaveCauseSerde.shape}},
  "outcome": {shape: {kind: 'ref', resolve: () => SaveOutcomeSerde.shape}},
  "rollbackError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true}
}});
