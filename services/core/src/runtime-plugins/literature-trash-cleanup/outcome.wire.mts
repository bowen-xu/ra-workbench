/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_trash_cleanup/outcome.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import type {PluginDataError} from "../../data-interface/plugin-resources.wire.mts";
import {PluginDataErrorSerde} from "../../data-interface/plugin-resources.wire.mts";
import type {SafeDatabaseError} from "../native/safe-database-error.wire.mts";
import {SafeDatabaseErrorSerde} from "../native/safe-database-error.wire.mts";

export type TrashCleanupOutcome =
  {readonly "state": "notStarted"}
  | {readonly "state": "rolledBack"}
  | {readonly "state": "unknown"};

export const TrashCleanupOutcomeSerde = defineSerde<TrashCleanupOutcome>({kind:'enum',tag:"state",variants:[
{name:"notStarted",shape:{kind:'unit'},unit:true},
{name:"rolledBack",shape:{kind:'unit'},unit:true},
{name:"unknown",shape:{kind:'unit'},unit:true}
]});

export type TrashCleanupProblem =
  {readonly "kind": "binding"}
  | {readonly "kind": "planCycle"}
  | {readonly "kind": "notFound"}
  | {readonly "kind": "data"; readonly "diagnostic": PluginDataError}
  | {readonly "kind": "database"; readonly "diagnostic": SafeDatabaseError}
  | {readonly "kind": "owner"; readonly "diagnostic": string};

export const TrashCleanupProblemSerde = defineSerde<TrashCleanupProblem>({kind:'enum',tag:"kind",content:"diagnostic",variants:[
{name:"binding",shape:{kind:'unit'},unit:true},
{name:"planCycle",shape:{kind:'unit'},unit:true},
{name:"notFound",shape:{kind:'unit'},unit:true},
{name:"data",shape:{kind: 'ref', resolve: () => PluginDataErrorSerde.shape}},
{name:"database",shape:{kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}},
{name:"owner",shape:{kind: 'string'}}
]});

export interface TrashCleanupFailure {
  readonly "phase": string;
  readonly "problem": TrashCleanupProblem;
  readonly "outcome": TrashCleanupOutcome;
  readonly "itemId": (string | null);
  readonly "committedItemIds": readonly (string)[];
  readonly "rollbackError": (SafeDatabaseError | null);
}

export const TrashCleanupFailureSerde = defineSerde<TrashCleanupFailure>({kind:'struct',denyUnknown:false,fields:{
  "phase": {shape: {kind: 'string'}},
  "problem": {shape: {kind: 'ref', resolve: () => TrashCleanupProblemSerde.shape}},
  "outcome": {shape: {kind: 'ref', resolve: () => TrashCleanupOutcomeSerde.shape}},
  "itemId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "committedItemIds": {shape: {kind: 'array', item: {kind: 'string'}}},
  "rollbackError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true}
}});
