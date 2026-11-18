// Original command-error mapping; serialized fields share the frozen wire producer.
import {SemanticIndexError} from '../../ai/knowledge-contracts.mts';
import type {SemanticIndexCommandError as CommandError} from './model.wire.mts';
export {SemanticIndexError};
export {SemanticIndexCommandErrorSerde} from './model.wire.mts';
export type {SemanticIndexCommandError} from './model.wire.mts';
export type {PendingEmbeddingJob,ReconciliationCounts,ReconciliationGeneration,ReconciliationRecord,ReconciliationSummary} from '@research-assistant/workbench-backend-sdk/semantic-index';
export const SemanticIndexCommandError={from(error:SemanticIndexError):CommandError{const code=error.kind==='InvalidInput'?'invalid_input':error.kind==='Canceled'?'canceled':error.kind==='Provider'?'provider_error':['EngineLoad','EngineAbiMismatch','EngineProtocol','EngineOperation'].includes(error.kind)?'index_error':error.kind==='Database'||error.kind==='Storage'?'storage_error':'worker_unavailable';const message=code==='invalid_input'?'语义索引请求无效或当前状态不可执行':code==='canceled'?'语义索引任务已取消':code==='provider_error'?'embedding provider 调用失败；可检查设置后重试':code==='index_error'?'必需的 LanceDB 语义引擎不可用；请修复组件后重试':code==='storage_error'?'语义索引控制状态保存失败；请检查本地存储':'语义索引后台任务暂时不可用';return{code,message};}};
