/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_duplicate_undo/outcome.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import type {PluginDataError} from "../../data-interface/plugin-resources.wire.mts";
import {PluginDataErrorSerde} from "../../data-interface/plugin-resources.wire.mts";
import type {SafeDatabaseError} from "../native/safe-database-error.wire.mts";
import {SafeDatabaseErrorSerde} from "../native/safe-database-error.wire.mts";

export type UndoPhase =
  "header"
  | "snapshot"
  | "preparation"
  | "begin"
  | "classificationLoad"
  | "classificationCheck"
  | "nalLoad"
  | "nalCheck"
  | "nalDelete"
  | "nalRevision"
  | "classificationDelete"
  | "classificationRevision"
  | "restore"
  | "search"
  | "commit"
  | "unknown";

export const UndoPhaseSerde = defineSerde<UndoPhase>({kind:'enum',variants:[
{name:"header",shape:{kind:'unit'},unit:true},
{name:"snapshot",shape:{kind:'unit'},unit:true},
{name:"preparation",shape:{kind:'unit'},unit:true},
{name:"begin",shape:{kind:'unit'},unit:true},
{name:"classificationLoad",shape:{kind:'unit'},unit:true},
{name:"classificationCheck",shape:{kind:'unit'},unit:true},
{name:"nalLoad",shape:{kind:'unit'},unit:true},
{name:"nalCheck",shape:{kind:'unit'},unit:true},
{name:"nalDelete",shape:{kind:'unit'},unit:true},
{name:"nalRevision",shape:{kind:'unit'},unit:true},
{name:"classificationDelete",shape:{kind:'unit'},unit:true},
{name:"classificationRevision",shape:{kind:'unit'},unit:true},
{name:"restore",shape:{kind:'unit'},unit:true},
{name:"search",shape:{kind:'unit'},unit:true},
{name:"commit",shape:{kind:'unit'},unit:true},
{name:"unknown",shape:{kind:'unit'},unit:true}
]});

export type UndoCause =
  {readonly "kind": "missing"}
  | {readonly "kind": "snapshotCodec"; readonly "diagnostic": string}
  | {readonly "kind": "conflict"}
  | {readonly "kind": "structure"}
  | {readonly "kind": "structureCodec"; readonly "diagnostic": UndoJsonCodec}
  | {readonly "kind": "data"; readonly "diagnostic": PluginDataError}
  | {readonly "kind": "database"; readonly "diagnostic": SafeDatabaseError}
  | {readonly "kind": "binding"; readonly "diagnostic": string}
  | {readonly "kind": "bindingCodec"; readonly "diagnostic": {readonly "reason": string; readonly "codec": UndoJsonCodec}}
  | {readonly "kind": "owner"; readonly "diagnostic": string};

export const UndoCauseSerde = defineSerde<UndoCause>({kind:'enum',tag:"kind",content:"diagnostic",variants:[
{name:"missing",shape:{kind:'unit'},unit:true},
{name:"snapshotCodec",shape:{kind: 'string'}},
{name:"conflict",shape:{kind:'unit'},unit:true},
{name:"structure",shape:{kind:'unit'},unit:true},
{name:"structureCodec",shape:{kind: 'ref', resolve: () => UndoJsonCodecSerde.shape}},
{name:"data",shape:{kind: 'ref', resolve: () => PluginDataErrorSerde.shape}},
{name:"database",shape:{kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}},
{name:"binding",shape:{kind: 'string'}},
{name:"bindingCodec",shape:{kind:'struct',denyUnknown:false,fields:{
  "reason": {shape: {kind: 'string'}},
  "codec": {shape: {kind: 'ref', resolve: () => UndoJsonCodecSerde.shape}}
}}},
{name:"owner",shape:{kind: 'string'}}
]});

export interface UndoJsonCodec {
  readonly "category": string;
  readonly "line": bigint;
  readonly "column": bigint;
}

export const UndoJsonCodecSerde = defineSerde<UndoJsonCodec>({kind:'struct',denyUnknown:false,fields:{
  "category": {shape: {kind: 'string'}},
  "line": {shape: {kind: 'usize'}},
  "column": {shape: {kind: 'usize'}}
}});

export interface UndoProblem {
  readonly "phase": UndoPhase;
  readonly "cause": UndoCause;
}

export const UndoProblemSerde = defineSerde<UndoProblem>({kind:'struct',denyUnknown:false,fields:{
  "phase": {shape: {kind: 'ref', resolve: () => UndoPhaseSerde.shape}},
  "cause": {shape: {kind: 'ref', resolve: () => UndoCauseSerde.shape}}
}});

export type UndoOutcome =
  "notStarted"
  | "rolledBack"
  | "unknown";

export const UndoOutcomeSerde = defineSerde<UndoOutcome>({kind:'enum',variants:[
{name:"notStarted",shape:{kind:'unit'},unit:true},
{name:"rolledBack",shape:{kind:'unit'},unit:true},
{name:"unknown",shape:{kind:'unit'},unit:true}
]});

export interface UndoFailure {
  readonly "problem": UndoProblem;
  readonly "outcome": UndoOutcome;
  readonly "rollbackError": (SafeDatabaseError | null);
}

export const UndoFailureSerde = defineSerde<UndoFailure>({kind:'struct',denyUnknown:false,fields:{
  "problem": {shape: {kind: 'ref', resolve: () => UndoProblemSerde.shape}},
  "outcome": {shape: {kind: 'ref', resolve: () => UndoOutcomeSerde.shape}},
  "rollbackError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true}
}});
