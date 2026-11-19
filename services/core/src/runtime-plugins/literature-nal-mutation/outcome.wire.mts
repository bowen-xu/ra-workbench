/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_nal_mutation/outcome.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import {NalMutationRejectionSerde,type NalMutationRejection} from '@research-assistant/workbench-backend-sdk/nal-mutation';
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import type {BootstrapProblem} from "../literature-nal-bootstrap/outcome.wire.mts";
import {BootstrapProblemSerde} from "../literature-nal-bootstrap/outcome.wire.mts";
import type {AnnotationProblem} from "../literature-nal-annotation/outcome.wire.mts";
import {AnnotationProblemSerde} from "../literature-nal-annotation/outcome.wire.mts";
import type {PluginDataError} from "../../data-interface/plugin-resources.wire.mts";
import {PluginDataErrorSerde} from "../../data-interface/plugin-resources.wire.mts";
import type {SafeDatabaseError} from "../native/safe-database-error.wire.mts";
import {SafeDatabaseErrorSerde} from "../native/safe-database-error.wire.mts";

export type MutationPhase =
  "begin"
  | "startup"
  | "revisionCheck"
  | "mutation"
  | "termRead"
  | "kindUsage"
  | "relationKind"
  | "statementInsert"
  | "link"
  | "revision"
  | "finalLoad"
  | "commit";

export const MutationPhaseSerde = defineSerde<MutationPhase>({kind:'enum',variants:[
{name:"begin",shape:{kind:'unit'},unit:true},
{name:"startup",shape:{kind:'unit'},unit:true},
{name:"revisionCheck",shape:{kind:'unit'},unit:true},
{name:"mutation",shape:{kind:'unit'},unit:true},
{name:"termRead",shape:{kind:'unit'},unit:true},
{name:"kindUsage",shape:{kind:'unit'},unit:true},
{name:"relationKind",shape:{kind:'unit'},unit:true},
{name:"statementInsert",shape:{kind:'unit'},unit:true},
{name:"link",shape:{kind:'unit'},unit:true},
{name:"revision",shape:{kind:'unit'},unit:true},
{name:"finalLoad",shape:{kind:'unit'},unit:true},
{name:"commit",shape:{kind:'unit'},unit:true}
]});

export type MutationCause =
  {readonly "kind": "startup"; readonly "diagnostic": BootstrapProblem}
  | {readonly "kind": "link"; readonly "diagnostic": AnnotationProblem}
  | {readonly "kind": "data"; readonly "diagnostic": PluginDataError}
  | {readonly "kind": "database"; readonly "diagnostic": SafeDatabaseError}
  | {readonly "kind": "rejected"; readonly "diagnostic": NalMutationRejection}
  | {readonly "kind": "conflict"}
  | {readonly "kind": "binding"; readonly "diagnostic": string}
  | {readonly "kind": "owner"; readonly "diagnostic": string};

export const MutationCauseSerde = defineSerde<MutationCause>({kind:'enum',tag:"kind",content:"diagnostic",variants:[
{name:"startup",shape:{kind: 'ref', resolve: () => BootstrapProblemSerde.shape}},
{name:"link",shape:{kind: 'ref', resolve: () => AnnotationProblemSerde.shape}},
{name:"data",shape:{kind: 'ref', resolve: () => PluginDataErrorSerde.shape}},
{name:"database",shape:{kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}},
{name:"rejected",shape:{kind: 'ref', resolve: () => NalMutationRejectionSerde.shape}},
{name:"conflict",shape:{kind:'unit'},unit:true},
{name:"binding",shape:{kind: 'string'}},
{name:"owner",shape:{kind: 'string'}}
]});

export interface MutationProblem {
  readonly "phase": MutationPhase;
  readonly "cause": MutationCause;
}

export const MutationProblemSerde = defineSerde<MutationProblem>({kind:'struct',denyUnknown:false,fields:{
  "phase": {shape: {kind: 'ref', resolve: () => MutationPhaseSerde.shape}},
  "cause": {shape: {kind: 'ref', resolve: () => MutationCauseSerde.shape}}
}});

export type MutationOutcome =
  {readonly "status": "notStarted"}
  | {readonly "status": "rolledBack"}
  | {readonly "status": "committed"; readonly "revision": bigint}
  | {readonly "status": "unknown"; readonly "observedRevision": (bigint | null)};

export const MutationOutcomeSerde = defineSerde<MutationOutcome>({kind:'enum',tag:"status",variants:[
{name:"notStarted",shape:{kind:'unit'},unit:true},
{name:"rolledBack",shape:{kind:'unit'},unit:true},
{name:"committed",shape:{kind:'struct',denyUnknown:false,fields:{
  "revision": {shape: {kind: 'i64'}}
}}},
{name:"unknown",shape:{kind:'struct',denyUnknown:false,fields:{
  "observedRevision": {shape: {kind: 'option', item: {kind: 'i64'}}}
}}}
]});

export interface MutationFailure {
  readonly "problem": MutationProblem;
  readonly "outcome": MutationOutcome;
  readonly "rollbackError": (SafeDatabaseError | null);
}

export const MutationFailureSerde = defineSerde<MutationFailure>({kind:'struct',denyUnknown:false,fields:{
  "problem": {shape: {kind: 'ref', resolve: () => MutationProblemSerde.shape}},
  "outcome": {shape: {kind: 'ref', resolve: () => MutationOutcomeSerde.shape}},
  "rollbackError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true}
}});
