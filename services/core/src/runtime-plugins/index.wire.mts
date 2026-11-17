/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/mod.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface RuntimePluginError {
  readonly "code": string;
  readonly "message": string;
  readonly "packageKey": (string | null);
  readonly "resource": (string | null);
}

export const RuntimePluginErrorSerde = defineSerde<RuntimePluginError>({kind:'struct',denyUnknown:false,fields:{
  "code": {shape: {kind: 'string'}},
  "message": {shape: {kind: 'string'}},
  "packageKey": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "resource": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true}
}});

export interface RuntimePluginPackage {
  readonly "packageKey": string;
  readonly "manifest": JsonValue;
}

export const RuntimePluginPackageSerde = defineSerde<RuntimePluginPackage>({kind:'struct',denyUnknown:false,fields:{
  "packageKey": {shape: {kind: 'string'}},
  "manifest": {shape: {kind: 'json'}}
}});

export interface RuntimePluginListing {
  readonly "packages": readonly (RuntimePluginPackage)[];
  readonly "nativeWritingPreview": boolean;
}

export const RuntimePluginListingSerde = defineSerde<RuntimePluginListing>({kind:'struct',denyUnknown:false,fields:{
  "packages": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => RuntimePluginPackageSerde.shape}}},
  "nativeWritingPreview": {shape: {kind: 'bool'}}
}});
