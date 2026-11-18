/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_attachments/failure.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import type {PluginDataError} from "../../data-interface/plugin-resources.wire.mts";
import {PluginDataErrorSerde} from "../../data-interface/plugin-resources.wire.mts";
import type {SafeDatabaseError} from "../native/safe-database-error.wire.mts";
import {SafeDatabaseErrorSerde} from "../native/safe-database-error.wire.mts";

export type AttachmentSql =
  "notStarted"
  | "statementFailed"
  | "returned"
  | "rolledBack"
  | "committed"
  | "unknown";

export const AttachmentSqlSerde = defineSerde<AttachmentSql>({kind:'enum',variants:[
{name:"notStarted",shape:{kind:'unit'},unit:true},
{name:"statementFailed",shape:{kind:'unit'},unit:true},
{name:"returned",shape:{kind:'unit'},unit:true},
{name:"rolledBack",shape:{kind:'unit'},unit:true},
{name:"committed",shape:{kind:'unit'},unit:true},
{name:"unknown",shape:{kind:'unit'},unit:true}
]});

export interface AttachmentProgress {
  readonly "phase": string;
  readonly "sql": AttachmentSql;
  readonly "attachmentId": (string | null);
  readonly "contentPublishReturned": boolean;
  readonly "attachmentInsertReturned": boolean;
  readonly "duplicateInsertReturns": bigint;
}

export const AttachmentProgressSerde = defineSerde<AttachmentProgress>({kind:'struct',denyUnknown:false,fields:{
  "phase": {shape: {kind: 'string'}},
  "sql": {shape: {kind: 'ref', resolve: () => AttachmentSqlSerde.shape}},
  "attachmentId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "contentPublishReturned": {shape: {kind: 'bool'}},
  "attachmentInsertReturned": {shape: {kind: 'bool'}},
  "duplicateInsertReturns": {shape: {kind: 'usize'}}
}});

export interface AttachmentFailure {
  readonly "progress": AttachmentProgress;
  readonly "code": string;
  readonly "message": string;
  readonly "data": (PluginDataError | null);
  readonly "database": (SafeDatabaseError | null);
  readonly "rollback": (SafeDatabaseError | null);
}

export const AttachmentFailureSerde = defineSerde<AttachmentFailure>({kind:'struct',denyUnknown:false,fields:{
  "progress": {shape: {kind: 'ref', resolve: () => AttachmentProgressSerde.shape}},
  "code": {shape: {kind: 'string'}},
  "message": {shape: {kind: 'string'}},
  "data": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => PluginDataErrorSerde.shape}}, skipNone: true},
  "database": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true},
  "rollback": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true}
}});
