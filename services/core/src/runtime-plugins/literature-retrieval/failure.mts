// Original retrieval categories and safe finite source/provider/storage diagnostics.
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {NativeFailureSerde} from '../literature-hbs/failure.mts';
import {EmbeddingCallError} from '../../ai/embedding.mts';
import {ProviderErrorKind} from '../../ai/provider/model.mts';
import {ConceptRetrievalError,SemanticIndexError} from '../../ai/knowledge-contracts.mts';
import {StorageError} from '../../storage/error.mts';
import {Failure,FailureCause,type DecisionOrigin} from '../../ai/structured-resource-validation/flow.mts';
import {BoundaryFailure,type HbsOutcome} from '../../hbs-storage/boundary.mts';
import {PluginDataError} from '../../data-interface/plugin-resources.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {HbsOperationError} from '../literature-hbs/failure.mts';
type Kind='Boundary'|'Original'|'Embedding'|'Data'|'Rejected'|'Native'|'Unsettled';
export class Error extends globalThis.Error{
  constructor(readonly kind:Kind,readonly detail:unknown=null){super(kind);this.name='RetrievalError';}
  static from(cause:unknown){if(cause instanceof Error)return cause;if(cause instanceof ConceptRetrievalError)return new Error('Original',cause);if(cause instanceof SemanticIndexError)return new Error('Original',new ConceptRetrievalError('SemanticIndex',cause));if(cause instanceof EmbeddingCallError)return new Error('Embedding',cause);if(cause instanceof PluginDataError)return new Error('Data',cause);if(cause instanceof NativeHostError)return new Error('Native',cause);if(cause instanceof StorageError)return new Error('Original',new ConceptRetrievalError('Storage',cause));return new Error('Original',new ConceptRetrievalError('Database',cause as globalThis.Error));}
  get boundary(){return this.detail as BoundaryFailure;}
  intoWire(client:string|null,trace:string|null,phase:string,outcome:HbsOutcome):Record<string,unknown>{let code:string,message:string,cause:FailureCause|null=null;
    switch(this.kind){
      case'Original':{const error=this.detail as ConceptRetrievalError,value=originalMessage(error);if(error.kind==='SemanticIndex'){const semantic=error.detail as SemanticIndexError,token=semantic.kind==='InvalidInput'?'invalid_input':semantic.kind==='EngineLoad'?'engine_load_failed':semantic.kind==='EngineAbiMismatch'?'engine_abi_mismatch':semantic.kind==='EngineProtocol'?'engine_protocol_invalid':semantic.kind==='EngineOperation'||semantic.kind==='Provider'?String(semantic.detail):semantic.kind==='Database'?'database_failed':semantic.kind==='Storage'?'storage_unavailable':semantic.kind==='WorkerUnavailable'?'worker_unavailable':'canceled';if(token!==''&&Buffer.byteLength(token)<=100&&/^[a-zA-Z0-9_-]+$/u.test(token))value.semanticError={code:token};}return attach(value,client,trace);}
      case'Embedding':{const error=this.detail as EmbeddingCallError,value=original(new ConceptRetrievalError('Provider'));if(error.kind==='Configuration')value.providerError={code:'embedding_configuration'};else{const provider=error.providerError!,detail:Record<string,unknown>={code:ProviderErrorKind.code(provider.kind)};if(provider.retryAfterMs!==null)detail.retryAfterMs=provider.retryAfterMs;value.providerError=detail;}return attach(value,client,trace);}
      case'Boundary':{const[message,diagnostic]=HbsOperationError.boundary(this.boundary).intoWire();return attach({code:'storage_error',message,nativeFailure:diagnostic===null?null:decodeJsonValue(NativeFailureSerde.encode(diagnostic))},client,trace);}
      case'Data':code='storage_error';message='概念网络数据库操作失败';cause=FailureCause.SourceData(this.detail as PluginDataError);break;
      case'Rejected':{const rejected=this.detail as{message:string;origin:DecisionOrigin};code='invalid_input';message=rejected.message;cause=FailureCause.NativeRejection(rejected.origin);break;}
      case'Native':{const error=this.detail as NativeHostError;if(error.operationId===null)error.operationId=trace;const code=error.code,[message,diagnostic]=HbsOperationError.native(error,phase,outcome).intoWire();return attach({code,message,nativeFailure:diagnostic===null?null:decodeJsonValue(NativeFailureSerde.encode(diagnostic))},client,trace);}
      case'Unsettled':code='worker_unavailable';message='概念网络检索工作未确认结算，请核对原请求与预览。';break;
    }
    const value:Record<string,unknown>={code,message};if(cause!==null){const[converted,diagnostic]=HbsOperationError.boundary(new BoundaryFailure(new Failure(message,cause),phase,outcome)).intoWire();value.message=converted;value.nativeFailure=diagnostic===null?null:decodeJsonValue(NativeFailureSerde.encode(diagnostic));}else value.outcome='unknown';return attach(value,client,trace);
  }
}
function attach(value:Record<string,unknown>,client:string|null,trace:string|null){value.retrievalOperation='preview';if(client!==null)value.clientRequestId=client;if(trace!==null)value.traceId=trace;return value;}
export function original(error:unknown){if(!(error instanceof ConceptRetrievalError))throw error;return originalMessage(error);}
function originalMessage(error:ConceptRetrievalError):Record<string,unknown>{const code=error.kind==='InvalidInput'?'invalid_input':error.kind==='NotFound'?'not_found':error.kind==='Expired'?'expired':error.kind==='QueryMismatch'?'query_mismatch':error.kind==='AlreadyConsumed'?'already_consumed':error.kind==='Provider'?'provider_unavailable':error.kind==='Canceled'?'canceled':error.kind==='SemanticIndex'?'semantic_index_unavailable':error.kind==='Database'||error.kind==='Storage'?'storage_error':'worker_unavailable';return{code,message:error.toString()};}
