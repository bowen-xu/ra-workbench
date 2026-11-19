// Original stable phase/cause/outcome diagnostics; runtime causes retain their owned errors.
import type {PluginDataError} from '../../data-interface/plugin-resources.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
import {BootstrapProblem} from '../literature-nal-bootstrap/outcome.mts';
import {CaptureError} from '../literature-nal-bootstrap/error.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {MergeProblemSerde,MergeFailureSerde,type MergeCause as WireMergeCause,type MergePhase,type MergeOutcome} from './outcome.wire.mts';
export type {MergePhase,MergeOutcome} from './outcome.wire.mts';
export {MergeCauseSerde,MergePhaseSerde,MergeOutcomeSerde,MergeProblemSerde,MergeFailureSerde} from './outcome.wire.mts';
/** The original boxed BootstrapProblem is a runtime owner, not its serialized DTO. */
export type MergeCause=Exclude<WireMergeCause,{kind:'nal'}>|{kind:'nal';diagnostic:BootstrapProblem};
function display(cause:MergeCause){switch(cause.kind){case'missing':return'找不到文献或附件';case'binding':return'合并准备与本次候选不匹配。';case'snapshotCodec':return`DOI 元数据请求失败：${cause.diagnostic}`;case'data':return`文献数据库操作失败：${cause.diagnostic.safeCause}`;case'database':case'nal':return`文献数据库操作失败：${cause.diagnostic}`;case'owner':return'文献数据库操作失败，请重试';}}
export class MergeProblem extends Error{
 constructor(readonly phase:MergePhase,override readonly cause:MergeCause){super(display(cause));}
 static binding(phase:MergePhase,reason:string){return new MergeProblem(phase,{kind:'binding',diagnostic:reason});}
 static sql(phase:MergePhase,operation:string,error:unknown){return new MergeProblem(phase,{kind:'database',diagnostic:SafeDatabaseError.sql(operation,error)});}
 static data(phase:MergePhase,cause:PluginDataError){return new MergeProblem(phase,phase==='nal'?{kind:'nal',diagnostic:BootstrapProblem.capture('finalLoad','network',new CaptureError('data',cause))}:{kind:'data',diagnostic:cause});}
 code(){return this.cause.kind==='missing'?'not_found':this.cause.kind==='binding'?'plugin_host_response_mismatch':this.cause.kind==='snapshotCodec'?'connector_error':'storage_error';}
 /** Apply the original finite wire shape only when exporting; never replace the owned cause. */
 toJSON():JsonValue{return writeShape(MergeProblemSerde.shape,{phase:this.phase,cause:this.cause});}
}
export class MergeFailure extends Error{constructor(readonly problem:MergeProblem,readonly outcome:MergeOutcome,readonly rollbackError:SafeDatabaseError|null=null,readonly operationId:string|null=null){super(outcome==='unknown'?'合并提交或回滚结果未知，禁止自动重试。':problem.message);}toJSON():JsonValue{return writeShape(MergeFailureSerde.shape,{problem:this.problem,outcome:this.outcome,rollbackError:this.rollbackError,operationId:this.operationId});}}
