// Original reading_units/failure.rs. Original object/revision identity and outcome survive safe diagnostics.
import {readingUnitRejectionV1Message} from '@research-assistant/workbench-backend-sdk/reading-units';
import {PluginDataError} from '../../data-interface/plugin-resources.mts';
import {DataError} from '../../data-interface/error.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
export type {ReadingUnitOutcome, ReadingUnitProblem} from './failure.wire.mts';
import type {ReadingUnitOutcome, ReadingUnitProblem} from './failure.wire.mts';
export class ReadingUnitFailure extends Error {
  outcome: ReadingUnitOutcome = 'notStarted'; readingUnitId: string | null = null; currentRevision: bigint | null = null; rollbackError: SafeDatabaseError | null = null;
  constructor(public phase: string, readonly problem: ReadingUnitProblem) {super('reading unit operation failed'); this.name = 'ReadingUnitFailure';}
  static data(phase: string, cause: unknown): ReadingUnitFailure {if (!(cause instanceof PluginDataError)) throw cause; return new ReadingUnitFailure(phase, {kind: 'data', diagnostic: cause});}
  static sql(phase: string, cause: unknown): ReadingUnitFailure {return new ReadingUnitFailure(phase, {kind: 'database', diagnostic: SafeDatabaseError.sql(phase, cause)});}
  static owner(cause: unknown): ReadingUnitFailure {if (!(cause instanceof DataError)) throw cause; if (cause.kind === 'Sql') return ReadingUnitFailure.sql('owner', cause.cause); return new ReadingUnitFailure('owner', {kind: 'owner', diagnostic: ({Unavailable: 'DATA_RUNTIME_UNAVAILABLE', Pair: 'DATA_RUNTIME_PAIR_INVALID', Log: 'DATA_RUNTIME_LOG', Admission: 'DATA_RUNTIME_ADMISSION'} as const)[cause.kind]});}
  static unknown(): ReadingUnitFailure {const failure = new ReadingUnitFailure('execution', {kind: 'owner', diagnostic: 'READING_UNIT_WORKER_UNSETTLED'}); failure.outcome = 'unknown'; return failure;}
  native(): NativeHostError {
    let code: string, message: string; switch (this.problem.kind) {case 'domain': code = 'invalid_input'; message = readingUnitRejectionV1Message(this.problem.diagnostic); break; case 'missing': code = 'not_found'; message = '找不到研究对象或来源锚点'; break; case 'revisionConflict': code = 'revision_conflict'; message = this.currentRevision === null ? '对象版本冲突' : `对象版本冲突；当前版本为 ${this.currentRevision}`; break; case 'binding': code = 'plugin_host_response_mismatch'; message = '阅读单元准备与本次输入不匹配。'; break; default: code = 'storage_error'; message = '知识数据保存失败，请重试；若持续失败请检查本地存储状态';}
    if (this.outcome === 'committed') message = '阅读单元已提交，返回读取失败；请刷新核对，禁止自动重放。' + message; if (this.outcome === 'unknown') message = '阅读单元保存结果未知，禁止自动重试。' + message;
    const error = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, code, message); error.currentRevision = this.currentRevision; if (this.problem.kind === 'data') error.dataError = this.problem.diagnostic; error.readingUnits = this; return error;
  }
  toJSON() {return {phase: this.phase, outcome: this.outcome, readingUnitId: this.readingUnitId, currentRevision: this.currentRevision, problem: this.problem, ...(this.rollbackError === null ? {} : {rollbackError: this.rollbackError})};}
}
