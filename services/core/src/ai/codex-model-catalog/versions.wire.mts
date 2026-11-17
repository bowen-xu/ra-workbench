/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/ai/codex_model_catalog/versions.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface CodexCatalogVersions {
  readonly "runtimeVersion": string;
  readonly "selectedVersion": string;
  readonly "availableVersions": readonly (string)[];
}

export const CodexCatalogVersionsSerde = defineSerde<CodexCatalogVersions>({kind:'struct',denyUnknown:true,fields:{
  "runtimeVersion": {shape: {kind: 'string'}},
  "selectedVersion": {shape: {kind: 'string'}},
  "availableVersions": {shape: {kind: 'array', item: {kind: 'string'}}}
}});

export interface Release {
  readonly "tag_name": string;
  readonly "draft": boolean;
  readonly "prerelease": boolean;
}

export const ReleaseSerde = defineSerde<Release>({kind:'struct',denyUnknown:false,fields:{
  "tag_name": {shape: {kind: 'string'}},
  "draft": {shape: {kind: 'bool'}},
  "prerelease": {shape: {kind: 'bool'}}
}});
