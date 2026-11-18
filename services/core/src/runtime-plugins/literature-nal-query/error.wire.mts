/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_nal_query/error.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import type {PluginDataError} from "../../data-interface/plugin-resources.wire.mts";
import {PluginDataErrorSerde} from "../../data-interface/plugin-resources.wire.mts";
import type {SafeDatabaseError} from "../native/safe-database-error.wire.mts";
import {SafeDatabaseErrorSerde} from "../native/safe-database-error.wire.mts";

export type QueryOutcome =
  {readonly "status": "notStarted"}
  | {readonly "status": "rolledBack"}
  | {readonly "status": "committed"; readonly "revision": bigint}
  | {readonly "status": "unknown"; readonly "observedRevision": (bigint | null)};

export const QueryOutcomeSerde = defineSerde<QueryOutcome>({kind:'enum',tag:"status",variants:[
{name:"notStarted",shape:{kind:'unit'},unit:true},
{name:"rolledBack",shape:{kind:'unit'},unit:true},
{name:"committed",shape:{kind:'struct',denyUnknown:false,fields:{
  "revision": {shape: {kind: 'i64'}}
}}},
{name:"unknown",shape:{kind:'struct',denyUnknown:false,fields:{
  "observedRevision": {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true}
}}}
]});

export type QueryCause =
  {readonly "kind": "conflict"}
  | {readonly "kind": "invalidStructure"}
  | {readonly "kind": "data"; readonly "diagnostic": PluginDataError}
  | {readonly "kind": "database"; readonly "diagnostic": SafeDatabaseError};

export const QueryCauseSerde = defineSerde<QueryCause>({kind:'enum',tag:"kind",content:"diagnostic",variants:[
{name:"conflict",shape:{kind:'unit'},unit:true},
{name:"invalidStructure",shape:{kind:'unit'},unit:true},
{name:"data",shape:{kind: 'ref', resolve: () => PluginDataErrorSerde.shape}},
{name:"database",shape:{kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}
]});

export interface QueryFailure {
  readonly "cause": QueryCause;
  readonly "outcome": QueryOutcome;
  readonly "rollbackError": (SafeDatabaseError | null);
}

export const QueryFailureSerde = defineSerde<QueryFailure>({kind:'struct',denyUnknown:false,fields:{
  "cause": {shape: {kind: 'ref', resolve: () => QueryCauseSerde.shape}},
  "outcome": {shape: {kind: 'ref', resolve: () => QueryOutcomeSerde.shape}},
  "rollbackError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true}
}});
