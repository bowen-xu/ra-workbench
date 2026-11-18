/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_duplicate_merge/outcome.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import type {PluginDataError} from "../../data-interface/plugin-resources.wire.mts";
import {PluginDataErrorSerde} from "../../data-interface/plugin-resources.wire.mts";
import type {SafeDatabaseError} from "../native/safe-database-error.wire.mts";
import {SafeDatabaseErrorSerde} from "../native/safe-database-error.wire.mts";
import type {BootstrapProblem} from "../literature-nal-bootstrap/outcome.wire.mts";
import {BootstrapProblemSerde} from "../literature-nal-bootstrap/outcome.wire.mts";

export type MergePhase =
  "header"
  | "preparation"
  | "begin"
  | "outer"
  | "search"
  | "titles"
  | "timestamp"
  | "nal"
  | "classification"
  | "snapshot"
  | "history"
  | "commit"
  | "unknown";

export const MergePhaseSerde = defineSerde<MergePhase>({kind:'enum',variants:[
{name:"header",shape:{kind:'unit'},unit:true},
{name:"preparation",shape:{kind:'unit'},unit:true},
{name:"begin",shape:{kind:'unit'},unit:true},
{name:"outer",shape:{kind:'unit'},unit:true},
{name:"search",shape:{kind:'unit'},unit:true},
{name:"titles",shape:{kind:'unit'},unit:true},
{name:"timestamp",shape:{kind:'unit'},unit:true},
{name:"nal",shape:{kind:'unit'},unit:true},
{name:"classification",shape:{kind:'unit'},unit:true},
{name:"snapshot",shape:{kind:'unit'},unit:true},
{name:"history",shape:{kind:'unit'},unit:true},
{name:"commit",shape:{kind:'unit'},unit:true},
{name:"unknown",shape:{kind:'unit'},unit:true}
]});

export type MergeCause =
  {readonly "kind": "missing"}
  | {readonly "kind": "binding"; readonly "diagnostic": string}
  | {readonly "kind": "snapshotCodec"; readonly "diagnostic": string}
  | {readonly "kind": "data"; readonly "diagnostic": PluginDataError}
  | {readonly "kind": "database"; readonly "diagnostic": SafeDatabaseError}
  | {readonly "kind": "nal"; readonly "diagnostic": BootstrapProblem}
  | {readonly "kind": "owner"; readonly "diagnostic": string};

export const MergeCauseSerde = defineSerde<MergeCause>({kind:'enum',tag:"kind",content:"diagnostic",variants:[
{name:"missing",shape:{kind:'unit'},unit:true},
{name:"binding",shape:{kind: 'string'}},
{name:"snapshotCodec",shape:{kind: 'string'}},
{name:"data",shape:{kind: 'ref', resolve: () => PluginDataErrorSerde.shape}},
{name:"database",shape:{kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}},
{name:"nal",shape:{kind: 'ref', resolve: () => BootstrapProblemSerde.shape}},
{name:"owner",shape:{kind: 'string'}}
]});

export interface MergeProblem {
  readonly "phase": MergePhase;
  readonly "cause": MergeCause;
}

export const MergeProblemSerde = defineSerde<MergeProblem>({kind:'struct',denyUnknown:false,fields:{
  "phase": {shape: {kind: 'ref', resolve: () => MergePhaseSerde.shape}},
  "cause": {shape: {kind: 'ref', resolve: () => MergeCauseSerde.shape}}
}});

export type MergeOutcome =
  "notStarted"
  | "rolledBack"
  | "unknown";

export const MergeOutcomeSerde = defineSerde<MergeOutcome>({kind:'enum',variants:[
{name:"notStarted",shape:{kind:'unit'},unit:true},
{name:"rolledBack",shape:{kind:'unit'},unit:true},
{name:"unknown",shape:{kind:'unit'},unit:true}
]});

export interface MergeFailure {
  readonly "problem": MergeProblem;
  readonly "outcome": MergeOutcome;
  readonly "rollbackError": (SafeDatabaseError | null);
  readonly "operationId": (string | null);
}

export const MergeFailureSerde = defineSerde<MergeFailure>({kind:'struct',denyUnknown:false,fields:{
  "problem": {shape: {kind: 'ref', resolve: () => MergeProblemSerde.shape}},
  "outcome": {shape: {kind: 'ref', resolve: () => MergeOutcomeSerde.shape}},
  "rollbackError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true},
  "operationId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true}
}});
