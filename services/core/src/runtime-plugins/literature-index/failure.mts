// Original finite index errors and Deferred settlement barrier.
import {SemanticIndexError} from '../../ai/knowledge-contracts.mts';
import {StorageError} from '../../storage/error.mts';
import {Failure,Flow,FailureCause,type DecisionOrigin} from '../../ai/structured-resource-validation/flow.mts';
import {OwnedTransaction,BoundaryError,BoundaryFailure,settleWith,confirmWith,type HbsOutcome,type Outcome} from '../../hbs-storage/boundary.mts';
import type {Connection} from '../../storage/connection.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
import {HbsOperationError} from '../literature-hbs/failure.mts';
import {SemanticIndexCommandError} from './model.mts';
import type {Need} from './decisions.mts';
type Kind='Original'|'Native'|'Rejected'|'Conflict'|'Need'|'Boundary'|'Unsettled';
export class Error extends globalThis.Error{
  constructor(readonly kind:Kind,readonly detail:unknown=null){super(kind);this.name='IndexError';}
  static fromSemantic(error:SemanticIndexError){return new Error('Original',error);}
  static fromDatabase(error:globalThis.Error){return this.fromSemantic(SemanticIndexError.fromDatabase(error));}
  static fromStorage(error:StorageError){return this.fromSemantic(SemanticIndexError.fromStorage(error));}
  static fromNative(error: unknown,outcome:HbsOutcome='notStarted'){if (!(error instanceof NativeHostError)) throw error; return new Error('Native',{error,outcome});}
  static from(cause:unknown){if(cause instanceof Error)return cause;if(cause instanceof SemanticIndexError)return this.fromSemantic(cause);if(cause instanceof NativeHostError)return this.fromNative(cause);if(cause instanceof StorageError)return this.fromStorage(cause);return this.fromDatabase(cause as globalThis.Error);}
  static mismatch(){return this.fromSemantic(new SemanticIndexError('EngineProtocol','index decision kind mismatch'));}
  get need(){return this.detail as Need;}
  get boundary(){return this.detail as BoundaryFailure<Error>;}
  needsRecovery(){return this.kind==='Unsettled'||this.kind==='Boundary'&&this.boundary.needsRecovery();}
  intoWire(operation:string,id:string|null):Record<string,unknown>{let wire:Record<string,unknown>;
    switch(this.kind){
      case'Original':{const error=this.detail as SemanticIndexError;let cause:unknown=null;if(error.kind==='Database')cause=SafeDatabaseError.sql('execution',error.detail).toJSON();else if(error.kind==='InvalidInput')cause={code:'invalid_input',safeCause:error.detail};else if(error.kind==='Provider')cause={code:error.detail};else if(error.kind==='EngineOperation'&&typeof error.detail==='string'&&Buffer.byteLength(error.detail)<=100&&/^[a-zA-Z0-9_-]*$/u.test(error.detail))cause={code:error.detail};wire=original(error);if(cause!==null)wire.indexCause=cause;break;}
      case'Boundary':{const failure=this.boundary;wire=failure.failure.error.intoWire(operation,id);const[,diagnostic]=HbsOperationError.boundary(new BoundaryFailure(new Failure(String(wire.message),failure.failure.cause),failure.phase,failure.outcome,failure.rollbackError)).intoWire();wire.nativeFailure=diagnostic;break;}
      case'Native':{const{error,outcome}=this.detail as{error:NativeHostError;outcome:HbsOutcome},code=error.code,[message,diagnostic]=HbsOperationError.native(error,'validation',outcome).intoWire();wire={code,message,nativeFailure:diagnostic};break;}
      case'Rejected':{const{message,origin}=this.detail as{message:string;origin:DecisionOrigin};wire={code:'invalid_input',message,packageKey:origin.packageKey,instanceId:origin.instanceId,nativeRequestId:origin.nativeRequestId};break;}
      case'Conflict':{const origin=this.detail as DecisionOrigin;wire={code:'plugin_host_source_state_changed',message:'语义索引状态在等待规则期间已变化，请重新读取后重试。',packageKey:origin.packageKey,instanceId:origin.instanceId,nativeRequestId:origin.nativeRequestId};break;}
      case'Unsettled':case'Need':wire={code:'worker_unavailable',message:'语义索引工作未确认结算，请核对原任务状态。',outcome:'unknown'};break;
    }
    wire.indexOperation=operation;if(id!==null)wire[operation==='job'?'jobId':operation==='retry'?'representationId':operation==='rebuild'?'embeddingSpaceId':'operationId']=id;return wire;
  }
}
export function original(error:SemanticIndexError):Record<string,unknown>{return SemanticIndexCommandError.from(error);}
export async function deferred<T>(db:Connection,operation:(tx:Connection)=>Promise<T>):Promise<T>{let tx;try{tx=await OwnedTransaction.begin(db);}catch(cause){throw new Error('Boundary',new BoundaryFailure(Failure.sql(Error.from(cause),'begin',cause),'begin','notStarted'));}try{let result:Outcome<T,Flow<Error,Need>>;try{result={ok:true,value:await operation(db)};}catch(cause){const error=Error.from(cause);let failure:Flow<Error,Need>;if(error.kind==='Need')failure=Flow.need(error.need);else if(error.kind==='Original'&&(error.detail as SemanticIndexError).kind==='Database')failure=Flow.fail(Failure.sql(error,'write',(error.detail as SemanticIndexError).detail));else if(error.kind==='Rejected'){const{message,origin}=error.detail as{message:string;origin:DecisionOrigin};failure=Flow.fail(new Failure(new Error('Rejected',{message,origin:structuredClone(origin)}),FailureCause.NativeRejection(origin)));}else failure=Flow.original(error);result={ok:false,error:failure};}const settled=await settleWith(tx,result,'write',true,true,Error.from,()=>new Error('Unsettled'));try{return confirmWith(db,settled,true,()=>new Error('Unsettled'));}catch(cause){if(!(cause instanceof BoundaryError))throw cause;throw cause.kind==='failure'?new Error('Boundary',cause.failure):new Error('Need',cause.pause.need());}}finally{await tx[Symbol.asyncDispose]();}}
