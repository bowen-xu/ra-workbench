// Original finite static/runtime file index dispatch and original source failure ownership.
import type {Connection} from '../../storage/connection.mts';
import type {FileVersion} from '@research-assistant/agent-core/workspace';
import {WritingContextError} from '../writing-context.mts';
import {WritingSubmissionError} from '../writing-submission.mts';
import {Error as WorkspaceError} from '../writing-submission/workspace.mts';
import type {NativeHostError} from '../../runtime-plugins/native/index.mts';
import type {PreparedIndex} from '../../runtime-plugins/writing-projects/files/agent-index.mts';
import type {WritingWorkspaceSource} from '../writing-workspace.mts';
export class IndexFailure extends Error{constructor(readonly kind:'Original'|'Source',readonly original:WritingContextError|NativeHostError){super(original.message,{cause:original});}map(original:(cause:WritingContextError)=>WorkspaceError){return this.kind==='Original'?original(this.original as WritingContextError):WorkspaceError.fromSubmission(WritingSubmissionError.fromNative(this.original as NativeHostError));}}
export class FileIndex{
 private constructor(private readonly kind:'static'|'runtime',private readonly value:WritingWorkspaceSource|PreparedIndex|null){}
 static original(source:WritingWorkspaceSource|null){return new FileIndex('static',source);}static runtime(source:PreparedIndex){return new FileIndex('runtime',source);}
 private source(){if(this.value===null)throw new IndexFailure('Original',new WritingContextError('Unavailable'));return this.value as WritingWorkspaceSource;}
 async checkUnregistered(db:Connection,manuscript:string,path:string){if(this.kind==='runtime')return (this.value as PreparedIndex).checkUnregistered(db,manuscript,path);try{return await this.source().checkUnregistered(db,manuscript,path);}catch(cause){if(cause instanceof IndexFailure)throw cause;throw new IndexFailure('Original',cause as WritingContextError);}}
 async checkRegistered(db:Connection,manuscript:string,path:string,before:FileVersion){if(this.kind==='runtime')return (this.value as PreparedIndex).checkRegistered(db,manuscript,path,before);try{return await this.source().checkRegistered(db,manuscript,path,before);}catch(cause){if(cause instanceof IndexFailure)throw cause;throw new IndexFailure('Original',cause as WritingContextError);}}
 async registerCreated(db:Connection,manuscript:string,path:string,actual:FileVersion){if(this.kind==='runtime')return (this.value as PreparedIndex).registerCreated(db,manuscript,path,actual);try{return await this.source().registerCreated(db,manuscript,path,actual);}catch(cause){if(cause instanceof IndexFailure)throw cause;throw new IndexFailure('Original',cause as WritingContextError);}}
 async updateRegistered(db:Connection,manuscript:string,path:string,before:FileVersion,actual:FileVersion|null){if(this.kind==='runtime')return (this.value as PreparedIndex).updateRegistered(db,manuscript,path,before,actual);try{return await this.source().updateRegistered(db,manuscript,path,before,actual);}catch(cause){if(cause instanceof IndexFailure)throw cause;throw new IndexFailure('Original',cause as WritingContextError);}}
}
