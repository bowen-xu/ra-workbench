// Original finite static/runtime file index dispatch and original source failure ownership.
import type {Connection} from '../../storage/connection.mts';
import type {FileVersion} from '@research-assistant/agent-core/workspace';
import {isWritingContextError,writingContextErrorMessage,type WritingContextError} from '../writing-context.mts';
import {WritingSubmissionError} from '../writing-submission.mts';
import {Error as WorkspaceError} from '../writing-submission/workspace.mts';
import {NativeHostError} from '../../runtime-plugins/native/index.mts';
import type {PreparedIndex} from '../../runtime-plugins/writing-projects/files/agent-index.mts';
import type {WritingWorkspaceSource} from '../writing-workspace.mts';
export class IndexFailure extends Error{constructor(readonly kind:'Original'|'Source',readonly original:WritingContextError|NativeHostError){super(typeof original==='string'?writingContextErrorMessage(original):original.message,{cause:original});}map(original:(cause:WritingContextError)=>WorkspaceError){if(this.kind==='Original'){if(!isWritingContextError(this.original))throw this.original;return original(this.original);}if(!(this.original instanceof NativeHostError))throw this.original;return WorkspaceError.from(WritingSubmissionError.fromNative(this.original));}}
export class FileIndex{
 private constructor(private readonly kind:'static'|'runtime',private readonly value:WritingWorkspaceSource|PreparedIndex|null){}
 static original(source:WritingWorkspaceSource|null){return new FileIndex('static',source);}static runtime(source:PreparedIndex){return new FileIndex('runtime',source);}
 clone():FileIndex{return new FileIndex(this.kind,this.value);}
 private source(){if(this.value===null)throw new IndexFailure('Original','unavailable');return this.value as WritingWorkspaceSource;}
 async checkUnregistered(db:Connection,manuscript:string,path:string){if(this.kind==='runtime')return (this.value as PreparedIndex).checkUnregistered(db,manuscript,path);try{return await this.source().checkUnregistered(db,manuscript,path);}catch(cause){if(cause instanceof IndexFailure)throw cause;if(isWritingContextError(cause))throw new IndexFailure('Original',cause);throw cause;}}
 async checkRegistered(db:Connection,manuscript:string,path:string,before:FileVersion){if(this.kind==='runtime')return (this.value as PreparedIndex).checkRegistered(db,manuscript,path,before);try{return await this.source().checkRegistered(db,manuscript,path,before);}catch(cause){if(cause instanceof IndexFailure)throw cause;if(isWritingContextError(cause))throw new IndexFailure('Original',cause);throw cause;}}
 async registerCreated(db:Connection,manuscript:string,path:string,actual:FileVersion){if(this.kind==='runtime')return (this.value as PreparedIndex).registerCreated(db,manuscript,path,actual);try{return await this.source().registerCreated(db,manuscript,path,actual);}catch(cause){if(cause instanceof IndexFailure)throw cause;if(isWritingContextError(cause))throw new IndexFailure('Original',cause);throw cause;}}
 async updateRegistered(db:Connection,manuscript:string,path:string,before:FileVersion,actual:FileVersion|null){if(this.kind==='runtime')return (this.value as PreparedIndex).updateRegistered(db,manuscript,path,before,actual);try{return await this.source().updateRegistered(db,manuscript,path,before,actual);}catch(cause){if(cause instanceof IndexFailure)throw cause;if(isWritingContextError(cause))throw new IndexFailure('Original',cause);throw cause;}}
}
