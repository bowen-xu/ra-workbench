/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_reference_records/outcome.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import type {PluginDataError} from "../../data-interface/plugin-resources.wire.mts";
import {PluginDataErrorSerde} from "../../data-interface/plugin-resources.wire.mts";
import type {SafeDatabaseError} from "../native/safe-database-error.wire.mts";
import {SafeDatabaseErrorSerde} from "../native/safe-database-error.wire.mts";
import {type ReferenceRecordRejectionV1, ReferenceRecordRejectionV1Serde} from '@research-assistant/workbench-backend-sdk/reference-records';

export type ReferenceOutcome =
  "notStarted"
  | "rolledBack"
  | "committed"
  | "unknown";

export const ReferenceOutcomeSerde = defineSerde<ReferenceOutcome>({kind:'enum',variants:[
{name:"notStarted",shape:{kind:'unit'},unit:true},
{name:"rolledBack",shape:{kind:'unit'},unit:true},
{name:"committed",shape:{kind:'unit'},unit:true},
{name:"unknown",shape:{kind:'unit'},unit:true}
]});

export interface ReferenceProgress {
  readonly "phase": string;
  readonly "outcome": ReferenceOutcome;
  readonly "recordId": (string | null);
  readonly "currentRevision": (bigint | null);
}

export const ReferenceProgressSerde = defineSerde<ReferenceProgress>({kind:'struct',denyUnknown:false,fields:{
  "phase": {shape: {kind: 'string'}},
  "outcome": {shape: {kind: 'ref', resolve: () => ReferenceOutcomeSerde.shape}},
  "recordId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "currentRevision": {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true}
}});

export type ReferenceProblem =
  {readonly "kind": "domain"; readonly "diagnostic": ReferenceRecordRejectionV1}
  | {readonly "kind": "missing"}
  | {readonly "kind": "revisionConflict"}
  | {readonly "kind": "data"; readonly "diagnostic": PluginDataError}
  | {readonly "kind": "database"; readonly "diagnostic": SafeDatabaseError}
  | {readonly "kind": "binding"}
  | {readonly "kind": "owner"; readonly "diagnostic": string};

export const ReferenceProblemSerde = defineSerde<ReferenceProblem>({kind:'enum',tag:"kind",content:"diagnostic",variants:[
{name:"domain",shape:{kind: 'ref', resolve: () => ReferenceRecordRejectionV1Serde.shape}},
{name:"missing",shape:{kind:'unit'},unit:true},
{name:"revisionConflict",shape:{kind:'unit'},unit:true},
{name:"data",shape:{kind: 'ref', resolve: () => PluginDataErrorSerde.shape}},
{name:"database",shape:{kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}},
{name:"binding",shape:{kind:'unit'},unit:true},
{name:"owner",shape:{kind: 'string'}}
]});

export interface ReferenceFailure {
  readonly "progress": ReferenceProgress;
  readonly "problem": ReferenceProblem;
  readonly "rollbackError": (SafeDatabaseError | null);
}

export const ReferenceFailureSerde = defineSerde<ReferenceFailure>({kind:'struct',denyUnknown:false,fields:{
  "progress": {shape: {kind: 'ref', resolve: () => ReferenceProgressSerde.shape}, flatten: true},
  "problem": {shape: {kind: 'ref', resolve: () => ReferenceProblemSerde.shape}},
  "rollbackError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true}
}});
