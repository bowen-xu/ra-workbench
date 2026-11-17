/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_export/mod.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface ResearchExportRequest {
  readonly "targetDirectory": string;
}

export const ResearchExportRequestSerde = defineSerde<ResearchExportRequest>({kind:'struct',denyUnknown:true,fields:{
  "targetDirectory": {shape: {kind: 'string'}}
}});

export interface ResearchExportReport {
  readonly "folderName": string;
  readonly "fileCount": bigint;
  readonly "objectCount": bigint;
  readonly "sourceCount": bigint;
}

export const ResearchExportReportSerde = defineSerde<ResearchExportReport>({kind:'struct',denyUnknown:false,fields:{
  "folderName": {shape: {kind: 'string'}},
  "fileCount": {shape: {kind: 'usize'}},
  "objectCount": {shape: {kind: 'usize'}},
  "sourceCount": {shape: {kind: 'usize'}}
}});

export interface ResearchExportCommandError {
  readonly "code": string;
  readonly "message": string;
}

export const ResearchExportCommandErrorSerde = defineSerde<ResearchExportCommandError>({kind:'struct',denyUnknown:false,fields:{
  "code": {shape: {kind: 'string'}},
  "message": {shape: {kind: 'string'}}
}});
