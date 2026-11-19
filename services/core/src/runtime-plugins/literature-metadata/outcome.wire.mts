/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_metadata/outcome.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import {MetadataRejectionV1Serde, type MetadataRejectionV1} from '@research-assistant/workbench-backend-sdk/metadata';
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import type {PluginDataError} from "../../data-interface/plugin-resources.wire.mts";
import {PluginDataErrorSerde} from "../../data-interface/plugin-resources.wire.mts";
import type {SafeDatabaseError} from "../native/safe-database-error.wire.mts";
import {SafeDatabaseErrorSerde} from "../native/safe-database-error.wire.mts";
import type {SaveOutcome} from "../literature-catalog/save/error.wire.mts";
import {SaveOutcomeSerde} from "../literature-catalog/save/error.wire.mts";

export type MetadataPhaseOutcome =
  {readonly "state": "notStarted"}
  | {readonly "state": "rolledBack"}
  | {readonly "state": "committed"}
  | {readonly "state": "statementReturned"; readonly "affectedRows": bigint}
  | {readonly "state": "statementFailed"}
  | {readonly "state": "unknown"};

export const MetadataPhaseOutcomeSerde = defineSerde<MetadataPhaseOutcome>({kind:'enum',tag:"state",variants:[
{name:"notStarted",shape:{kind:'unit'},unit:true},
{name:"rolledBack",shape:{kind:'unit'},unit:true},
{name:"committed",shape:{kind:'unit'},unit:true},
{name:"statementReturned",shape:{kind:'struct',denyUnknown:false,fields:{
  "affectedRows": {shape: {kind: 'u64'}}
}}},
{name:"statementFailed",shape:{kind:'unit'},unit:true},
{name:"unknown",shape:{kind:'unit'},unit:true}
]});

export type MetadataProblem =
  {readonly "kind": "domain"; readonly "diagnostic": MetadataRejectionV1}
  | {readonly "kind": "data"; readonly "diagnostic": PluginDataError}
  | {readonly "kind": "database"; readonly "diagnostic": SafeDatabaseError}
  | {readonly "kind": "binding"}
  | {readonly "kind": "owner"; readonly "diagnostic": string}
  | {readonly "kind": "connector"; readonly "diagnostic": string};

export const MetadataProblemSerde = defineSerde<MetadataProblem>({kind:'enum',tag:"kind",content:"diagnostic",variants:[
{name:"domain",shape:{kind: 'ref', resolve: () => MetadataRejectionV1Serde.shape}},
{name:"data",shape:{kind: 'ref', resolve: () => PluginDataErrorSerde.shape}},
{name:"database",shape:{kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}},
{name:"binding",shape:{kind:'unit'},unit:true},
{name:"owner",shape:{kind: 'string'}},
{name:"connector",shape:{kind: 'string'}}
]});

export interface MetadataFailure {
  readonly "phase": string;
  readonly "problem": MetadataProblem;
  readonly "outcome": MetadataPhaseOutcome;
  readonly "firstSave": (SaveOutcome | null);
  readonly "itemId": (string | null);
  readonly "completedStatements": readonly (string)[];
  readonly "rollbackError": (SafeDatabaseError | null);
}

export const MetadataFailureSerde = defineSerde<MetadataFailure>({kind:'struct',denyUnknown:false,fields:{
  "phase": {shape: {kind: 'string'}},
  "problem": {shape: {kind: 'ref', resolve: () => MetadataProblemSerde.shape}},
  "outcome": {shape: {kind: 'ref', resolve: () => MetadataPhaseOutcomeSerde.shape}},
  "firstSave": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SaveOutcomeSerde.shape}}, skipNone: true},
  "itemId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "completedStatements": {shape: {kind: 'array', item: {kind: 'string'}}},
  "rollbackError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true}
}});
