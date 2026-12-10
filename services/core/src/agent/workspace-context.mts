import {encodeJsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {ContextText} from "@research-assistant/agent-core/submission";
import type {Connection} from "../storage/connection.mts";
import type {WorkspaceScope} from "./workspace-resources.mts";
/** Migrated from packages/workbench-native-sdk/src/writing_context.rs at 864a8e559bad8324e60bd030f61c1c7e3c06fc43. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface WorkspaceContextRequest {
  readonly "manuscriptId": string;
  readonly "files": readonly (WorkspaceContextFile)[];
}

export const WorkspaceContextRequestSerde: Serde<WorkspaceContextRequest> = defineSerde<WorkspaceContextRequest>({kind:'struct',denyUnknown:true,fields:{
  "manuscriptId": {shape: {kind: 'uuid'}},
  "files": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => WritingContextFileSerde.shape}}}
}});

export interface WorkspaceContextFile {
  readonly "relativePath": string;
  readonly "expectedDiskSha256": string;
  readonly "buffer": (WorkspaceContextBuffer | null);
  readonly "selection": (WorkspaceContextSelection | null);
}

export const WritingContextFileSerde: Serde<WorkspaceContextFile> = defineSerde<WorkspaceContextFile>({kind:'struct',denyUnknown:true,fields:{
  "relativePath": {shape: {kind: 'string'}},
  "expectedDiskSha256": {shape: {kind: 'string'}},
  "buffer": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => WritingContextBufferSerde.shape}}},
  "selection": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => WritingContextSelectionSerde.shape}}}
}});

export interface WorkspaceContextBuffer {
  readonly "revision": string;
  readonly "text": string;
}

export const WritingContextBufferSerde: Serde<WorkspaceContextBuffer> = defineSerde<WorkspaceContextBuffer>({kind:'struct',denyUnknown:true,fields:{
  "revision": {shape: {kind: 'uuid'}},
  "text": {shape: {kind: 'string'}}
}});

export interface WorkspaceContextSelection {
  readonly "startUtf16": bigint;
  readonly "endUtf16": bigint;
}

export const WritingContextSelectionSerde: Serde<WorkspaceContextSelection> = defineSerde<WorkspaceContextSelection>({kind:'struct',denyUnknown:true,fields:{
  "startUtf16": {shape: {kind: 'usize'}},
  "endUtf16": {shape: {kind: 'usize'}}
}});

export type WorkspaceContextError =
  "invalidInput"
  | "conflict"
  | "unavailable"
  | "budget";

export const WritingContextErrorSerde: Serde<WorkspaceContextError> = defineSerde<WorkspaceContextError>({kind:'enum',variants:[
{name:"invalidInput",shape:{kind:'unit'},unit:true},
{name:"conflict",shape:{kind:'unit'},unit:true},
{name:"unavailable",shape:{kind:'unit'},unit:true},
{name:"budget",shape:{kind:'unit'},unit:true}
]});

export function workspaceContextErrorMessage(value:WorkspaceContextError):string{
 if(value==="invalidInput")return "invalid writing context selection";
 if(value==="conflict")return "writing context changed; refresh its snapshot";
 if(value==="unavailable")return "writing context source unavailable";
 if(value==="budget")return "writing context exceeds its budget";
 throw new Error('invalid WorkspaceContextError');
}

export type SelectedWritingContext = (db: Connection, root: string, request: WorkspaceContextRequest) => Promise<readonly ContextText[]>;
export type CurrentWritingFile = (db: Connection, root: string, workspaceResource: string, path: string) => Promise<readonly ContextText[]>;
export interface WorkspaceContextSource {selected: SelectedWritingContext; currentFile: CurrentWritingFile}
export type ContextNeed = unknown;
/** Suspensions throw the unique Flow<WorkspaceContextError,ContextNeed>; owners settle SQL before awaiting. */
export type ContextRead<T> = Promise<T>;
export abstract class WorkspaceContextReader {
  resourceScope(): WorkspaceScope | null {return null;}
  abstract selected(db: Connection, root: string, request: WorkspaceContextRequest): ContextRead<readonly ContextText[]>;
  abstract currentFile(db: Connection, root: string, workspaceResource: string, path: string): ContextRead<readonly ContextText[]>;
}

/** Node thrown-value boundary for the original SDK-owned finite enum. */
export function isWorkspaceContextError(value:unknown):value is WorkspaceContextError{if(typeof value!=='string')return false;try{return WritingContextErrorSerde.decode(encodeJsonValue(value))===value;}catch{return false;}}
