/** One-time generated Serde boundary from packages/agent-core/src/workspace.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export const MAX_FILES = 10000;

export const MAX_FILE_BYTES = 256 * 1024 * 1024;

export const MAX_WORKSPACE_BYTES = 512 * 1024 * 1024;

export interface WorkspaceIdentity {
  readonly "lease_id": string;
  readonly "conversation_id": string;
  readonly "turn_id": string;
  readonly "environment_id": string;
}

export const WorkspaceIdentitySerde = defineSerde<WorkspaceIdentity>({kind:'struct',denyUnknown:true,fields:{
  "lease_id": {shape: {kind:'uuid'}},
  "conversation_id": {shape: {kind:'uuid'}},
  "turn_id": {shape: {kind:'uuid'}},
  "environment_id": {shape: {kind: 'string'}}
}});

export interface FileVersion {
  readonly "sha256": string;
  readonly "byte_size": bigint;
  readonly "executable": boolean;
}

export const FileVersionSerde = defineSerde<FileVersion>({kind:'struct',denyUnknown:true,fields:{
  "sha256": {shape: {kind: 'string'}},
  "byte_size": {shape: {kind: 'u64'}},
  "executable": {shape: {kind: 'bool'}}
}});

export interface EditorVersion {
  readonly "session_id": string;
  readonly "revision": string;
}

export const EditorVersionSerde = defineSerde<EditorVersion>({kind:'struct',denyUnknown:true,fields:{
  "session_id": {shape: {kind:'uuid'}},
  "revision": {shape: {kind:'uuid'}}
}});

export interface SourceVersion {
  readonly "resource_id": string;
  readonly "revision": string;
  readonly "editor": (EditorVersion | null);
}

export const SourceVersionSerde = defineSerde<SourceVersion>({kind:'struct',denyUnknown:true,fields:{
  "resource_id": {shape: {kind: 'string'}},
  "revision": {shape: {kind: 'string'}},
  "editor": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => EditorVersionSerde.shape}}}
}});

export interface WorkspaceFile {
  readonly "path": string;
  readonly "version": FileVersion;
}

export const WorkspaceFileSerde = defineSerde<WorkspaceFile>({kind:'struct',denyUnknown:true,fields:{
  "path": {shape: {kind: 'string'}},
  "version": {shape: {kind: 'ref', resolve: () => FileVersionSerde.shape}}
}});

export interface BaselineFile {
  readonly "file": WorkspaceFile;
  readonly "source": SourceVersion;
}

export const BaselineFileSerde = defineSerde<BaselineFile>({kind:'struct',denyUnknown:true,fields:{
  "file": {shape: {kind: 'ref', resolve: () => WorkspaceFileSerde.shape}},
  "source": {shape: {kind: 'ref', resolve: () => SourceVersionSerde.shape}}
}});

export interface WorkspaceManifest {
  readonly "schema_version": number;
  readonly "identity": WorkspaceIdentity;
  readonly "files": readonly (BaselineFile)[];
}

export const WorkspaceManifestSerde = defineSerde<WorkspaceManifest>({kind:'struct',denyUnknown:true,fields:{
  "schema_version": {shape: {kind: 'u32'}},
  "identity": {shape: {kind: 'ref', resolve: () => WorkspaceIdentitySerde.shape}},
  "files": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => BaselineFileSerde.shape}}}
}});

export type FileChangeKind =
  "added"
  | "modified"
  | "deleted";

export const FileChangeKindSerde = defineSerde<FileChangeKind>({kind:'enum',variants:[
{name:"added",shape:{kind:'unit'},unit:true},
{name:"modified",shape:{kind:'unit'},unit:true},
{name:"deleted",shape:{kind:'unit'},unit:true}
]});

export interface FileChange {
  readonly "kind": FileChangeKind;
  readonly "path": string;
  readonly "before": (FileVersion | null);
  readonly "after": (FileVersion | null);
  readonly "source": (SourceVersion | null);
}

export const FileChangeSerde = defineSerde<FileChange>({kind:'struct',denyUnknown:false,fields:{
  "kind": {shape: {kind: 'ref', resolve: () => FileChangeKindSerde.shape}},
  "path": {shape: {kind: 'string'}},
  "before": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => FileVersionSerde.shape}}},
  "after": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => FileVersionSerde.shape}}},
  "source": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SourceVersionSerde.shape}}}
}});
