// Original literature_lifecycle/outcome.rs; autocommit FAIL is never called a rollback.
import type {PluginDataError} from '../../data-interface/plugin-resources.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import type {SafeDatabaseError} from '../native/safe-database-error.mts';
export type {LifecycleOutcome} from './outcome.wire.mts';
import type {LifecycleOutcome} from './outcome.wire.mts';
export type LifecycleProblem = {kind: 'missing'} | {kind: 'binding'} | {kind: 'data'; diagnostic: PluginDataError} | {kind: 'database'; diagnostic: SafeDatabaseError} | {kind: 'owner'; diagnostic: string};
export class LifecycleFailure {
  rollbackError: SafeDatabaseError | null = null;
  constructor(readonly phase: string, readonly problem: LifecycleProblem, readonly outcome: LifecycleOutcome) {}
  native(batch: boolean): NativeHostError {
    let code: string, message: string;
    switch (this.problem.kind) {
      case 'missing': code = 'not_found'; message = batch ? '部分文献已归档、删除或不存在，请刷新后重试' : '找不到文献或附件'; break;
      case 'binding': code = 'plugin_host_response_mismatch'; message = '文献生命周期准备与本次请求不匹配。'; break;
      case 'data': code = 'storage_error'; message = '文献数据库操作失败：' + this.problem.diagnostic.safeCause; break;
      case 'database': code = 'storage_error'; message = `文献数据库操作失败：${this.problem.diagnostic}`; break;
      case 'owner': code = 'storage_error'; message = '文献数据库操作未完成。'; break;
    }
    if (this.outcome.state === 'unknown') message = '文献操作结果未知，禁止自动重试。' + message;
    else if (batch && code !== 'not_found') message = '批量移入回收站失败，本次操作未提交，请重试：' + message;
    const error = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, code, message); if (this.problem.kind === 'data') error.dataError = this.problem.diagnostic;
    error.literatureLifecycle = this; return error;
  }
  toJSON() {return {phase: this.phase, problem: this.problem, outcome: this.outcome, ...(this.rollbackError === null ? {} : {rollbackError: this.rollbackError.toJSON()})};}
}
