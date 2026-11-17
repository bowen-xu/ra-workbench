// Original trash_cleanup/outcome.rs. One failure retains the committed prefix and current item.
import type {PluginDataError} from '../../data-interface/plugin-resources.mts';
import type {SafeDatabaseError} from '../native/safe-database-error.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
export type {TrashCleanupOutcome} from './outcome.wire.mts';
import type {TrashCleanupOutcome} from './outcome.wire.mts';
export type TrashCleanupProblem = {kind: 'binding'} | {kind: 'planCycle'} | {kind: 'notFound'} | {kind: 'data'; diagnostic: PluginDataError} | {kind: 'database'; diagnostic: SafeDatabaseError} | {kind: 'owner'; diagnostic: string};
/** Node exception adaptation for original Result<_, TrashCleanupProblem>; never a public error string. */
export class ProblemFailure extends Error {constructor(readonly problem: TrashCleanupProblem) {super('trash_cleanup_problem');}}
export class TrashCleanupFailure extends Error {
  itemId: string | null = null; committedItemIds: string[] = []; rollbackError: SafeDatabaseError | null = null;
  constructor(readonly phase: string, readonly problem: TrashCleanupProblem, readonly outcome: TrashCleanupOutcome) {super(`trash_cleanup_failed (${phase})`); this.name = 'TrashCleanupFailure';}
  native(): NativeHostError {
    let code: string, message: string;
    switch (this.problem.kind) {
      case 'binding': code = 'plugin_host_response_mismatch'; message = '回收站清理准备与固定契约不匹配。'; break;
      case 'notFound': code = 'not_found'; message = '找不到文献或附件'; break;
      case 'planCycle': code = 'storage_error'; message = '文献数据库操作失败：Invalid parameter name: LITERATURE_CLEANUP_PLAN_CYCLE'; break;
      case 'data': code = 'storage_error'; message = '文献数据库操作失败：' + this.problem.diagnostic.safeCause; break;
      case 'database': code = 'storage_error'; message = `文献数据库操作失败：${this.problem.diagnostic}`; break;
      case 'owner': code = 'storage_error'; message = '文献数据库操作未完成。'; break;
    }
    if (this.outcome.state === 'unknown') message = '回收站清理结果未知，禁止自动重试。' + message;
    const error = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, code, message); if (this.problem.kind === 'data') error.dataError = this.problem.diagnostic; error.trashCleanup = this; return error;
  }
  toJSON() {return {phase: this.phase, problem: this.problem, outcome: this.outcome, ...(this.itemId === null ? {} : {itemId: this.itemId}), committedItemIds: this.committedItemIds, ...(this.rollbackError === null ? {} : {rollbackError: this.rollbackError.toJSON()})};}
  override toString(): string {return this.message;}
}
