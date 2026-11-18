/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_import_jobs/failure.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import {type SaveOutcome, SaveOutcomeSerde} from "../literature-catalog/save/error.wire.mts";

export type SqlOutcome =
  "notStarted"
  | "rolledBack"
  | "returned"
  | "statementFailed"
  | "unknown";

export const SqlOutcomeSerde = defineSerde<SqlOutcome>({kind:'enum',variants:[
{name:"notStarted",shape:{kind:'unit'},unit:true},
{name:"rolledBack",shape:{kind:'unit'},unit:true},
{name:"returned",shape:{kind:'unit'},unit:true},
{name:"statementFailed",shape:{kind:'unit'},unit:true},
{name:"unknown",shape:{kind:'unit'},unit:true}
]});

export interface ImportJobsProgress {
  readonly "phase": string;
  readonly "outcome": SqlOutcome;
  readonly "jobId": (string | null);
  readonly "resultId": (string | null);
  readonly "headerCommitted": (boolean | null);
  readonly "completedResultUpdates": (bigint | null);
  readonly "lastSave": (SaveOutcome | null);
  readonly "candidateId": (string | null);
  readonly "candidateInsertReturned": (boolean | null);
}

export const ImportJobsProgressSerde = defineSerde<ImportJobsProgress>({kind:'struct',denyUnknown:false,fields:{
  "phase": {shape: {kind: 'string'}},
  "outcome": {shape: {kind: 'ref', resolve: () => SqlOutcomeSerde.shape}},
  "jobId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "resultId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "headerCommitted": {shape: {kind: 'option', item: {kind: 'bool'}}},
  "completedResultUpdates": {shape: {kind: 'option', item: {kind: 'usize'}}},
  "lastSave": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SaveOutcomeSerde.shape}}},
  "candidateId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "candidateInsertReturned": {shape: {kind: 'option', item: {kind: 'bool'}}, skipNone: true}
}});
