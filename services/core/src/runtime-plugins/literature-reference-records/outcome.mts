// Original reference_records/outcome.rs. Preserve record/revision identity and committed versus unknown effects.
import {referenceRecordRejectionV1Message, type ReferenceRecordRejectionV1} from '@research-assistant/workbench-backend-sdk/reference-records';
import {DataError} from '../../data-interface/error.mts';
import {PluginDataError} from '../../data-interface/plugin-resources.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
export type {ReferenceOutcome} from './outcome.wire.mts';
import type {ReferenceOutcome} from './outcome.wire.mts';
export type ReferenceProblem = {kind: 'domain'; diagnostic: ReferenceRecordRejectionV1} | {kind: 'missing'} | {kind: 'revisionConflict'} | {kind: 'data'; diagnostic: PluginDataError} | {kind: 'database'; diagnostic: SafeDatabaseError} | {kind: 'binding'} | {kind: 'owner'; diagnostic: string};
export class ReferenceProgress {
  outcome: ReferenceOutcome = 'notStarted'; recordId: string | null = null; currentRevision: bigint | null = null;
  constructor(public phase: string) {}
  clone(): ReferenceProgress {return Object.assign(new ReferenceProgress(this.phase), this);}
  at(phase: string): ReferenceProgress {return Object.assign(this.clone(), {phase});}
  failure(problem: ReferenceProblem): ReferenceFailure {return new ReferenceFailure(this.clone(), problem);}
  data(cause: unknown): ReferenceFailure {if (!(cause instanceof PluginDataError)) throw cause; return this.failure({kind: 'data', diagnostic: cause});}
  database(cause: unknown): ReferenceFailure {return this.failure({kind: 'database', diagnostic: SafeDatabaseError.sql(this.phase, cause)});}
}
export class ReferenceFailure extends Error {
  rollbackError: SafeDatabaseError | null = null;
  constructor(readonly progress: ReferenceProgress, readonly problem: ReferenceProblem) {super('reference operation failed'); this.name = 'ReferenceFailure';}
  native(): NativeHostError {
    const p = this.progress; let code: string, message: string;
    switch (this.problem.kind) {
      case 'domain': code = 'invalid_input'; message = referenceRecordRejectionV1Message(this.problem.diagnostic); break;
      case 'missing': code = 'not_found'; message = '找不到参考条目'; break;
      case 'revisionConflict': code = 'revision_conflict'; message = p.currentRevision === null ? '参考条目版本冲突' : `参考条目版本冲突；当前版本为 v${p.currentRevision}`; break;
      case 'binding': code = 'plugin_host_response_mismatch'; message = '参考记录准备与本次请求不匹配。'; break;
      case 'data': code = 'storage_error'; message = '研究综合数据保存失败：' + this.problem.diagnostic.safeCause; break;
      case 'database': code = 'storage_error'; message = `研究综合数据保存失败：${this.problem.diagnostic}`; break;
      case 'owner': code = 'storage_error'; message = '研究综合数据拥有者不可用：' + this.problem.diagnostic; break;
    }
    if (p.outcome === 'committed') message = '参考条目已提交，但结果读取失败；请刷新核对，禁止自动重放。' + message; else if (p.outcome === 'unknown') message = '参考条目操作结果未知，禁止自动重试。' + message;
    const error = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, code, message); error.currentRevision = p.currentRevision; if (this.problem.kind === 'data') error.dataError = this.problem.diagnostic; error.referenceRecords = this; return error;
  }
  static owner(cause: unknown): ReferenceFailure {if (!(cause instanceof DataError)) throw cause; const problem: ReferenceProblem = cause.kind === 'Sql' ? {kind: 'database', diagnostic: SafeDatabaseError.sql('owner', cause.cause)} : {kind: 'owner', diagnostic: ({Unavailable: 'DATA_RUNTIME_UNAVAILABLE', Pair: 'DATA_RUNTIME_PAIR_INVALID', Log: 'DATA_RUNTIME_LOG', Admission: 'DATA_RUNTIME_ADMISSION'} as const)[cause.kind]}; return new ReferenceProgress('owner').failure(problem);}
  static unknown(phase: string, cause: string): ReferenceFailure {const progress = new ReferenceProgress(phase); progress.outcome = 'unknown'; return progress.failure({kind: 'owner', diagnostic: cause});}
  toJSON() {const {recordId, currentRevision, ...progress} = this.progress; return {...progress, ...(recordId === null ? {} : {recordId}), ...(currentRevision === null ? {} : {currentRevision}), problem: this.problem, ...(this.rollbackError === null ? {} : {rollbackError: this.rollbackError.toJSON()})};}
}
