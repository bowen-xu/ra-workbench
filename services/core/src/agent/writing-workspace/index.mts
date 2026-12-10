// Original finite static file index dispatch and original source failure ownership.
import type {Connection} from '../../storage/connection.mts';
import type {FileVersion} from '@research-assistant/agent-core/workspace';
import {isWritingContextError,writingContextErrorMessage,type WritingContextError} from '../writing-context.mts';
import {WritingSubmissionError} from '../writing-submission.mts';
import {Error as WorkspaceError} from '../writing-submission/workspace.mts';
import {NativeHostError} from '../../runtime-plugins/native/diagnostics.mts';
import type {WritingWorkspaceSource} from '../writing-workspace.mts';
export class IndexFailure extends Error{constructor(readonly kind:'Original'|'Source',readonly original:WritingContextError|NativeHostError){super(typeof original==='string'?writingContextErrorMessage(original):original.message,{cause:original});}map(original:(cause:WritingContextError)=>WorkspaceError){if(this.kind==='Original'){if(!isWritingContextError(this.original))throw this.original;return original(this.original);}if(!(this.original instanceof NativeHostError))throw this.original;return WorkspaceError.from(WritingSubmissionError.fromNative(this.original));}}
export class FileIndex{
 private constructor(private readonly value:WritingWorkspaceSource|null){}
 static original(source:WritingWorkspaceSource|null){return new FileIndex(source);}
 clone():FileIndex{return new FileIndex(this.value);}
 private source(){if(this.value===null)throw new IndexFailure('Original','unavailable');return this.value;}
 async checkUnregistered(db:Connection,manuscript:string,path:string){try{return await this.source().checkUnregistered(db,manuscript,path);}catch(cause){if(cause instanceof IndexFailure)throw cause;if(isWritingContextError(cause))throw new IndexFailure('Original',cause);throw cause;}}
 async checkRegistered(db:Connection,manuscript:string,path:string,before:FileVersion){try{return await this.source().checkRegistered(db,manuscript,path,before);}catch(cause){if(cause instanceof IndexFailure)throw cause;if(isWritingContextError(cause))throw new IndexFailure('Original',cause);throw cause;}}
 async registerCreated(db:Connection,manuscript:string,path:string,actual:FileVersion){try{return await this.source().registerCreated(db,manuscript,path,actual);}catch(cause){if(cause instanceof IndexFailure)throw cause;if(isWritingContextError(cause))throw new IndexFailure('Original',cause);throw cause;}}
 async updateRegistered(db:Connection,manuscript:string,path:string,before:FileVersion,actual:FileVersion|null){try{return await this.source().updateRegistered(db,manuscript,path,before,actual);}catch(cause){if(cause instanceof IndexFailure)throw cause;if(isWritingContextError(cause))throw new IndexFailure('Original',cause);throw cause;}}
}
