// Original captured native workspace input and finite manuscript index operations.
import type {WorkspaceInput,WorkspaceLease,WorkspaceStore} from './workspace.mts';
import type {WritingContextError} from './writing-context.mts';
import type {EditorVersion,FileVersion,WorkspaceIdentity,WorkspaceManifest} from '@research-assistant/agent-core/workspace';
import type {Connection} from '../storage/connection.mts';
import type {CheckpointRecord} from './writing-checkpoint-contracts.mts';
export interface EditorBuffer{path:string;expectedDiskSha256:string;editor:EditorVersion;text:string}
export interface WritingWorkspaceRequest{manuscriptId:string;buffers:readonly EditorBuffer[]}
export class WritingWorkspaceSnapshot{
 constructor(readonly manifest:WorkspaceManifest,readonly inputs:readonly WorkspaceInput[]){}
 async create(store:WorkspaceStore):Promise<WorkspaceLease>{try{return await store.create(this.manifest,this.inputs);}catch{throw 'unavailable';}}
}
export interface WritingWorkspaceSource{snapshot(db:Connection,root:string,scope:WorkspaceIdentity,request:WritingWorkspaceRequest):Promise<WritingWorkspaceSnapshot>;checkUnregistered(db:Connection,manuscript:string,path:string):Promise<void>;checkRegistered(db:Connection,manuscript:string,path:string,before:FileVersion):Promise<void>;registerCreated(db:Connection,manuscript:string,path:string,actual:FileVersion):Promise<void>;updateRegistered(db:Connection,manuscript:string,path:string,before:FileVersion,actual:FileVersion|null):Promise<void>;readCheckpoint(db:Connection,manuscript:string,path:string):Promise<CheckpointRecord|null>}
export * as snapshot from './writing-workspace/snapshot.mts';export * as absence from './writing-workspace/absence.mts';export * as index from './writing-workspace/index.mts';
export type ReadCheckpoint=WritingWorkspaceSource['readCheckpoint'];
