/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_nal_annotation/outcome.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import {NalAnnotationSerde,type NalAnnotation} from '@research-assistant/workbench-backend-sdk/nal-annotation';
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import type {BootstrapProblem} from "../literature-nal-bootstrap/outcome.wire.mts";
import {BootstrapProblemSerde} from "../literature-nal-bootstrap/outcome.wire.mts";
import type {PluginDataError} from "../../data-interface/plugin-resources.wire.mts";
import {PluginDataErrorSerde} from "../../data-interface/plugin-resources.wire.mts";
import type {SafeDatabaseError} from "../native/safe-database-error.wire.mts";
import {SafeDatabaseErrorSerde} from "../native/safe-database-error.wire.mts";

export type AnnotationPhase =
  "validation"
  | "begin"
  | "startup"
  | "decision"
  | "createNote"
  | "linkIdentity"
  | "linkLoad"
  | "linkConflict"
  | "linkNoteActive"
  | "linkTarget"
  | "linkInsert"
  | "revision"
  | "commit";

export const AnnotationPhaseSerde = defineSerde<AnnotationPhase>({kind:'enum',variants:[
{name:"validation",shape:{kind:'unit'},unit:true},
{name:"begin",shape:{kind:'unit'},unit:true},
{name:"startup",shape:{kind:'unit'},unit:true},
{name:"decision",shape:{kind:'unit'},unit:true},
{name:"createNote",shape:{kind:'unit'},unit:true},
{name:"linkIdentity",shape:{kind:'unit'},unit:true},
{name:"linkLoad",shape:{kind:'unit'},unit:true},
{name:"linkConflict",shape:{kind:'unit'},unit:true},
{name:"linkNoteActive",shape:{kind:'unit'},unit:true},
{name:"linkTarget",shape:{kind:'unit'},unit:true},
{name:"linkInsert",shape:{kind:'unit'},unit:true},
{name:"revision",shape:{kind:'unit'},unit:true},
{name:"commit",shape:{kind:'unit'},unit:true}
]});

export type AnnotationRejection =
  "invalidRequest"
  | "targetMissing"
  | "invalidAnnotationId"
  | "identityConflict"
  | "targetConflict"
  | "inactiveNote"
  | "invalidTargetKind";

export const AnnotationRejectionSerde = defineSerde<AnnotationRejection>({kind:'enum',variants:[
{name:"invalidRequest",shape:{kind:'unit'},unit:true},
{name:"targetMissing",shape:{kind:'unit'},unit:true},
{name:"invalidAnnotationId",shape:{kind:'unit'},unit:true},
{name:"identityConflict",shape:{kind:'unit'},unit:true},
{name:"targetConflict",shape:{kind:'unit'},unit:true},
{name:"inactiveNote",shape:{kind:'unit'},unit:true},
{name:"invalidTargetKind",shape:{kind:'unit'},unit:true}
]});

export type AnnotationCause =
  {readonly "kind": "startup"; readonly "diagnostic": BootstrapProblem}
  | {readonly "kind": "data"; readonly "diagnostic": PluginDataError}
  | {readonly "kind": "database"; readonly "diagnostic": SafeDatabaseError}
  | {readonly "kind": "rejected"; readonly "diagnostic": AnnotationRejection}
  | {readonly "kind": "noteCreation"; readonly "diagnostic": {readonly "code": string; readonly "safeCause": string; readonly "database": (SafeDatabaseError | null)}}
  | {readonly "kind": "binding"; readonly "diagnostic": string}
  | {readonly "kind": "annotationSnapshotChanged"}
  | {readonly "kind": "owner"; readonly "diagnostic": string};

export const AnnotationCauseSerde = defineSerde<AnnotationCause>({kind:'enum',tag:"kind",content:"diagnostic",variants:[
{name:"startup",shape:{kind: 'ref', resolve: () => BootstrapProblemSerde.shape}},
{name:"data",shape:{kind: 'ref', resolve: () => PluginDataErrorSerde.shape}},
{name:"database",shape:{kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}},
{name:"rejected",shape:{kind: 'ref', resolve: () => AnnotationRejectionSerde.shape}},
{name:"noteCreation",shape:{kind:'struct',denyUnknown:false,fields:{
  "code": {shape: {kind: 'string'}},
  "safeCause": {shape: {kind: 'string'}},
  "database": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true}
}}},
{name:"binding",shape:{kind: 'string'}},
{name:"annotationSnapshotChanged",shape:{kind:'unit'},unit:true},
{name:"owner",shape:{kind: 'string'}}
]});

export interface AnnotationProblem {
  readonly "phase": AnnotationPhase;
  readonly "cause": AnnotationCause;
}

export const AnnotationProblemSerde = defineSerde<AnnotationProblem>({kind:'struct',denyUnknown:false,fields:{
  "phase": {shape: {kind: 'ref', resolve: () => AnnotationPhaseSerde.shape}},
  "cause": {shape: {kind: 'ref', resolve: () => AnnotationCauseSerde.shape}}
}});

export type AnnotationOutcome =
  {readonly "status": "notStarted"}
  | {readonly "status": "rolledBack"}
  | {readonly "status": "committed"; readonly "annotation": NalAnnotation}
  | {readonly "status": "unknown"};

export const AnnotationOutcomeSerde = defineSerde<AnnotationOutcome>({kind:'enum',tag:"status",variants:[
{name:"notStarted",shape:{kind:'unit'},unit:true},
{name:"rolledBack",shape:{kind:'unit'},unit:true},
{name:"committed",shape:{kind:'struct',denyUnknown:false,fields:{
  "annotation": {shape: {kind: 'ref', resolve: () => NalAnnotationSerde.shape}}
}}},
{name:"unknown",shape:{kind:'unit'},unit:true}
]});

export interface AnnotationFailure {
  readonly "problem": AnnotationProblem;
  readonly "outcome": AnnotationOutcome;
  readonly "rollbackError": (SafeDatabaseError | null);
}

export const AnnotationFailureSerde = defineSerde<AnnotationFailure>({kind:'struct',denyUnknown:false,fields:{
  "problem": {shape: {kind: 'ref', resolve: () => AnnotationProblemSerde.shape}},
  "outcome": {shape: {kind: 'ref', resolve: () => AnnotationOutcomeSerde.shape}},
  "rollbackError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true}
}});
