/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/management.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import {type RuntimePluginPackage, RuntimePluginPackageSerde} from "./index.wire.mts";
import {type RuntimePluginError, RuntimePluginErrorSerde} from "./index.wire.mts";

export interface ManagedPluginRow {
  readonly "package": RuntimePluginPackage;
  readonly "enabled": boolean;
  readonly "removed": boolean;
  readonly "startupPackageKey": (string | null);
  readonly "origin": string;
  readonly "diagnostic": (RuntimePluginError | null);
  readonly "updatedAt"?: (string | null);
  readonly "sizeBytes"?: (number | null);
  readonly "readmeMarkdown"?: (string | null);
  readonly "changelogMarkdown"?: (string | null);
}

export const ManagedPluginRowSerde = defineSerde<ManagedPluginRow>({kind:'struct',denyUnknown:false,fields:{
  "package": {shape: {kind: 'ref', resolve: () => RuntimePluginPackageSerde.shape}},
  "enabled": {shape: {kind: 'bool'}},
  "removed": {shape: {kind: 'bool'}},
  "startupPackageKey": {shape: {kind: 'option', item: {kind: 'string'}}},
  "origin": {shape: {kind: 'string'}},
  "diagnostic": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => RuntimePluginErrorSerde.shape}}},
  "updatedAt": {shape: {kind: 'option', item: {kind: 'string'}}},
  "sizeBytes": {shape: {kind: 'option', item: {kind: 'usize'}}},
  "readmeMarkdown": {shape: {kind: 'option', item: {kind: 'string'}}},
  "changelogMarkdown": {shape: {kind: 'option', item: {kind: 'string'}}}
}});

export interface ManagedPluginListing {
  readonly "revision": string;
  readonly "plugins": readonly (ManagedPluginRow)[];
}

export const ManagedPluginListingSerde = defineSerde<ManagedPluginListing>({kind:'struct',denyUnknown:false,fields:{
  "revision": {shape: {kind: 'string'}},
  "plugins": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => ManagedPluginRowSerde.shape}}}
}});

export interface ExportedPluginPackage {
  readonly "destination": string;
  readonly "bytes": number;
}

export const ExportedPluginPackageSerde = defineSerde<ExportedPluginPackage>({kind:'struct',denyUnknown:false,fields:{
  "destination": {shape: {kind: 'string'}},
  "bytes": {shape: {kind: 'usize'}}
}});
