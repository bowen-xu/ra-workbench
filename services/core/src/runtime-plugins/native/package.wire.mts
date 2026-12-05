/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/native/package.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface Manifest {
  readonly "formatVersion": number;
  readonly "id": string;
  readonly "version": string;
  readonly "apiVersion": number;
  readonly "nativeRole": ("preview" | "project" | "source" | null);
  readonly "displayName": (string | null);
  readonly "description": (string | null);
  readonly "dependencies": Requirements;
  readonly "provides": readonly (Capability)[];
  readonly "consumes": Requirements;
  readonly "native": NativeEntry;
}

export const ManifestSerde = defineSerde<Manifest>({kind:'struct',denyUnknown:true,fields:{
  "formatVersion": {shape: {kind: 'u32'}},
  "id": {shape: {kind: 'string'}},
  "version": {shape: {kind: 'string'}},
  "apiVersion": {shape: {kind: 'u32'}},
  "nativeRole": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "displayName": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "description": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "dependencies": {shape: {kind: 'ref', resolve: () => RequirementsSerde.shape}},
  "provides": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => CapabilitySerde.shape}}},
  "consumes": {shape: {kind: 'ref', resolve: () => RequirementsSerde.shape}},
  "native": {shape: {kind: 'ref', resolve: () => NativeEntrySerde.shape}}
}});

export interface Requirements {
  readonly "required": readonly (JsonValue)[];
  readonly "optional": readonly (JsonValue)[];
}

export const RequirementsSerde = defineSerde<Requirements>({kind:'struct',denyUnknown:true,fields:{
  "required": {shape: {kind: 'array', item: {kind: 'json'}}},
  "optional": {shape: {kind: 'array', item: {kind: 'json'}}}
}});

export interface Capability {
  readonly "id": string;
  readonly "version": number;
}

export const CapabilitySerde = defineSerde<Capability>({kind:'struct',denyUnknown:true,fields:{
  "id": {shape: {kind: 'string'}},
  "version": {shape: {kind: 'u32'}}
}});

export interface NativeEntry {
  readonly "role": ("preview" | "project" | "source" | null);
  readonly "protocolVersion": number;
  readonly "os": string;
  readonly "arch": string;
  readonly "entry": string;
  readonly "operations": (readonly string[] | undefined);
}

export const NativeEntrySerde = defineSerde<NativeEntry>({kind:'struct',denyUnknown:true,fields:{
  "role": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "protocolVersion": {shape: {kind: 'u32'}},
  "os": {shape: {kind: 'string'}},
  "arch": {shape: {kind: 'string'}},
  "entry": {shape: {kind: 'string'}},
  "operations": {shape: {kind: 'option', item: {kind: 'array', item: {kind: 'string'}}}, skipNone: true}
}});

export type PackageManifest =
  Manifest
  | CombinedManifest;

export const PackageManifestSerde = defineSerde<PackageManifest>({kind:'enum',untagged:true,variants:[
{name:"NativeOnly",shape:{kind: 'ref', resolve: () => ManifestSerde.shape}},
{name:"Combined",shape:{kind: 'ref', resolve: () => CombinedManifestSerde.shape}}
]});

export interface CombinedManifest {
  readonly "formatVersion": number;
  readonly "id": string;
  readonly "version": string;
  readonly "apiVersion": number;
  readonly "nativeRole": ("preview" | "project" | "source" | null);
  readonly "displayName": (string | null);
  readonly "description": (string | null);
  readonly "dependencies": Requirements;
  readonly "provides": readonly (Capability)[];
  readonly "consumes": CoreRequirements;
  readonly "native": NativeEntry;
  // A package of format 3 may carry a backend, a data declaration and an `agent` section beside its entry.
  // Native admission reads none of them: the plugin data declaration validates `data` and `agent`.
  readonly "backend": (JsonValue | null);
  readonly "data": (JsonValue | null);
  readonly "agent": (JsonValue | null);
  readonly "entry": string;
  readonly "styles": readonly (string)[];
  readonly "uiRuntime": string;
}

export const CombinedManifestSerde = defineSerde<CombinedManifest>({kind:'struct',denyUnknown:true,fields:{
  "formatVersion": {shape: {kind: 'u32'}},
  "id": {shape: {kind: 'string'}},
  "version": {shape: {kind: 'string'}},
  "apiVersion": {shape: {kind: 'u32'}},
  "nativeRole": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "displayName": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "description": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "dependencies": {shape: {kind: 'ref', resolve: () => RequirementsSerde.shape}},
  "provides": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => CapabilitySerde.shape}}},
  "consumes": {shape: {kind: 'ref', resolve: () => CoreRequirementsSerde.shape}},
  "native": {shape: {kind: 'ref', resolve: () => NativeEntrySerde.shape}},
  "backend": {shape: {kind: 'option', item: {kind: 'json'}}, skipNone: true},
  "data": {shape: {kind: 'option', item: {kind: 'json'}}, skipNone: true},
  "agent": {shape: {kind: 'option', item: {kind: 'json'}}, skipNone: true},
  "entry": {shape: {kind: 'string'}},
  "styles": {shape: {kind: 'array', item: {kind: 'string'}}},
  "uiRuntime": {shape: {kind: 'string'}}
}});

export interface CoreRequirements {
  readonly "required": readonly (CoreRequirement)[];
  readonly "optional": readonly (CoreRequirement)[];
}

export const CoreRequirementsSerde = defineSerde<CoreRequirements>({kind:'struct',denyUnknown:true,fields:{
  "required": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => CoreRequirementSerde.shape}}},
  "optional": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => CoreRequirementSerde.shape}}}
}});

export interface CoreRequirement {
  readonly "id": string;
  readonly "version": number;
  readonly "provider": (string | null);
}

export const CoreRequirementSerde = defineSerde<CoreRequirement>({kind:'struct',denyUnknown:true,fields:{
  "id": {shape: {kind: 'string'}},
  "version": {shape: {kind: 'u32'}},
  "provider": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true}
}});
