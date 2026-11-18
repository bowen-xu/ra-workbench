// Finite request-local checkpoint and file-index reads for original compensation checks.
import type {Connection} from '../../../storage/connection.mts';
import type {CheckpointRecord} from '../../writing-checkpoint-contracts.mts';
import type {WritingWorkspaceSource} from '../../writing-workspace.mts';
import {FileIndex} from '../../writing-workspace/index.mts';
import {LeaseError} from '../../workspace/index.mts';
import {Flow} from '../../../ai/structured-resource-validation/flow.mts';
import {Error as E} from '../workspace.mts';
export interface RestorationSource<P=never>{checkpoint(db:Connection,manuscript:string,path:string):Promise<CheckpointRecord|null>;index(path:string):Promise<FileIndex>}
export class StaticRestorationSource implements RestorationSource<never>{constructor(readonly source:WritingWorkspaceSource|null){}async checkpoint(db:Connection,manuscript:string,path:string){if(this.source===null)throw Flow.original(new E('Lease',new LeaseError('Conflict')));try{return await this.source.readCheckpoint(db,manuscript,path);}catch{throw Flow.original(new E('Lease',new LeaseError('Conflict')));}}async index(_path:string){return FileIndex.original(this.source);}}
