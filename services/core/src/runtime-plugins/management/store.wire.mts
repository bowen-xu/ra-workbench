/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/management/store.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface Selection {
  readonly "packageKey": (string | null);
  readonly "enabled": boolean;
  readonly "removed": boolean;
  readonly "manifest": (JsonValue | null);
}

export const SelectionSerde = defineSerde<Selection>({kind:'struct',denyUnknown:true,fields:{
  "packageKey": {shape: {kind: 'option', item: {kind: 'string'}}},
  "enabled": {shape: {kind: 'bool'}},
  "removed": {shape: {kind: 'bool'}},
  "manifest": {shape: {kind: 'option', item: {kind: 'json'}}, default: null}
}});

export interface Registry {
  readonly "formatVersion": number;
  readonly "plugins": Readonly<Record<string, Selection>>;
}

export const RegistrySerde = defineSerde<Registry>({kind:'struct',denyUnknown:true,fields:{
  "formatVersion": {shape: {kind: 'u32'}},
  "plugins": {shape: {kind: 'map', item: {kind: 'ref', resolve: () => SelectionSerde.shape}}}
}});
