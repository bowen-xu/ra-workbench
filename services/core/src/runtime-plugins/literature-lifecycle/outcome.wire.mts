/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_lifecycle/outcome.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import type {PluginDataError} from "../../data-interface/plugin-resources.wire.mts";
import {PluginDataErrorSerde} from "../../data-interface/plugin-resources.wire.mts";
import type {SafeDatabaseError} from "../native/safe-database-error.wire.mts";
import {SafeDatabaseErrorSerde} from "../native/safe-database-error.wire.mts";

export type LifecycleOutcome =
  {readonly "state": "notDispatched"}
  | {readonly "state": "statementReturned"; readonly "affectedRows": bigint}
  | {readonly "state": "statementFailed"}
  | {readonly "state": "rolledBack"}
  | {readonly "state": "unknown"};

export const LifecycleOutcomeSerde = defineSerde<LifecycleOutcome>({kind:'enum',tag:"state",variants:[
{name:"notDispatched",shape:{kind:'unit'},unit:true},
{name:"statementReturned",shape:{kind:'struct',denyUnknown:false,fields:{
  "affectedRows": {shape: {kind: 'u64'}}
}}},
{name:"statementFailed",shape:{kind:'unit'},unit:true},
{name:"rolledBack",shape:{kind:'unit'},unit:true},
{name:"unknown",shape:{kind:'unit'},unit:true}
]});

export type LifecycleProblem =
  {readonly "kind": "missing"}
  | {readonly "kind": "binding"}
  | {readonly "kind": "data"; readonly "diagnostic": PluginDataError}
  | {readonly "kind": "database"; readonly "diagnostic": SafeDatabaseError}
  | {readonly "kind": "owner"; readonly "diagnostic": string};

export const LifecycleProblemSerde = defineSerde<LifecycleProblem>({kind:'enum',tag:"kind",content:"diagnostic",variants:[
{name:"missing",shape:{kind:'unit'},unit:true},
{name:"binding",shape:{kind:'unit'},unit:true},
{name:"data",shape:{kind: 'ref', resolve: () => PluginDataErrorSerde.shape}},
{name:"database",shape:{kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}},
{name:"owner",shape:{kind: 'string'}}
]});

export interface LifecycleFailure {
  readonly "phase": string;
  readonly "problem": LifecycleProblem;
  readonly "outcome": LifecycleOutcome;
  readonly "rollbackError": (SafeDatabaseError | null);
}

export const LifecycleFailureSerde = defineSerde<LifecycleFailure>({kind:'struct',denyUnknown:false,fields:{
  "phase": {shape: {kind: 'string'}},
  "problem": {shape: {kind: 'ref', resolve: () => LifecycleProblemSerde.shape}},
  "outcome": {shape: {kind: 'ref', resolve: () => LifecycleOutcomeSerde.shape}},
  "rollbackError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true}
}});
