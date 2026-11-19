/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_reading_units/failure.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import type {PluginDataError} from "../../data-interface/plugin-resources.wire.mts";
import {PluginDataErrorSerde} from "../../data-interface/plugin-resources.wire.mts";
import type {SafeDatabaseError} from "../native/safe-database-error.wire.mts";
import {SafeDatabaseErrorSerde} from "../native/safe-database-error.wire.mts";
import {type ReadingUnitRejectionV1, ReadingUnitRejectionV1Serde} from '@research-assistant/workbench-backend-sdk/reading-units';

export type ReadingUnitOutcome =
  "notStarted"
  | "rolledBack"
  | "committed"
  | "unknown";

export const ReadingUnitOutcomeSerde = defineSerde<ReadingUnitOutcome>({kind:'enum',variants:[
{name:"notStarted",shape:{kind:'unit'},unit:true},
{name:"rolledBack",shape:{kind:'unit'},unit:true},
{name:"committed",shape:{kind:'unit'},unit:true},
{name:"unknown",shape:{kind:'unit'},unit:true}
]});

export type ReadingUnitProblem =
  {readonly "kind": "domain"; readonly "diagnostic": ReadingUnitRejectionV1}
  | {readonly "kind": "missing"}
  | {readonly "kind": "revisionConflict"}
  | {readonly "kind": "data"; readonly "diagnostic": PluginDataError}
  | {readonly "kind": "database"; readonly "diagnostic": SafeDatabaseError}
  | {readonly "kind": "owner"; readonly "diagnostic": string}
  | {readonly "kind": "binding"}
  | {readonly "kind": "codec"};

export const ReadingUnitProblemSerde = defineSerde<ReadingUnitProblem>({kind:'enum',tag:"kind",content:"diagnostic",variants:[
{name:"domain",shape:{kind: 'ref', resolve: () => ReadingUnitRejectionV1Serde.shape}},
{name:"missing",shape:{kind:'unit'},unit:true},
{name:"revisionConflict",shape:{kind:'unit'},unit:true},
{name:"data",shape:{kind: 'ref', resolve: () => PluginDataErrorSerde.shape}},
{name:"database",shape:{kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}},
{name:"owner",shape:{kind: 'string'}},
{name:"binding",shape:{kind:'unit'},unit:true},
{name:"codec",shape:{kind:'unit'},unit:true}
]});

export interface ReadingUnitFailure {
  readonly "phase": string;
  readonly "outcome": ReadingUnitOutcome;
  readonly "readingUnitId": (string | null);
  readonly "currentRevision": (bigint | null);
  readonly "problem": ReadingUnitProblem;
  readonly "rollbackError": (SafeDatabaseError | null);
}

export const ReadingUnitFailureSerde = defineSerde<ReadingUnitFailure>({kind:'struct',denyUnknown:false,fields:{
  "phase": {shape: {kind: 'string'}},
  "outcome": {shape: {kind: 'ref', resolve: () => ReadingUnitOutcomeSerde.shape}},
  "readingUnitId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "currentRevision": {shape: {kind: 'option', item: {kind: 'i64'}}},
  "problem": {shape: {kind: 'ref', resolve: () => ReadingUnitProblemSerde.shape}},
  "rollbackError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true}
}});
