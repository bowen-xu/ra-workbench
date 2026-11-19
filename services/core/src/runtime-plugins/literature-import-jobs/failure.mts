// Original literature_import_jobs/failure.rs. Phase and previous commits remain distinct.
import {PluginDataError} from '../../data-interface/plugin-resources.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
import type {SaveOutcome} from '../literature-catalog/save/error.mts';
export type SqlOutcome = 'notStarted' | 'rolledBack' | 'returned' | 'statementFailed' | 'unknown';
export const SqlOutcome = {NotStarted: 'notStarted', RolledBack: 'rolledBack', Returned: 'returned', StatementFailed: 'statementFailed', Unknown: 'unknown'} as const;
export class ImportJobsProgress {
  outcome: SqlOutcome = 'notStarted'; jobId: string | null = null; resultId: string | null = null;
  headerCommitted: boolean | null = false; completedResultUpdates: bigint | null = 0n; lastSave: SaveOutcome | null = null;
  candidateId: string | null = null; candidateInsertReturned: boolean | null = null;
  constructor(public phase: string) {}
  clone(): ImportJobsProgress {return Object.assign(new ImportJobsProgress(this.phase), this, {lastSave: structuredClone(this.lastSave)});}
  static unknown(phase: string): ImportJobsProgress {const value = new ImportJobsProgress(phase); value.outcome = 'unknown'; value.headerCommitted = null; value.completedResultUpdates = null; return value;}
  bind(error: unknown): NativeHostError {if (!(error instanceof NativeHostError)) throw error; error.importJobs = this.clone(); return error;}
  data(cause: unknown): NativeHostError {if (!(cause instanceof PluginDataError)) throw cause; const error = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'storage_error', `文献数据库操作失败：${cause.safeCause}`); error.dataError = cause; return this.bind(error);}
  database(phase: string, cause: unknown): NativeHostError {const safe = SafeDatabaseError.sql(phase, cause), error = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'storage_error', `文献数据库操作失败：${safe}`); error.saveDatabaseError = safe; return this.bind(error);}
  mismatch(): NativeHostError {return this.bind(NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_response_mismatch', '导入准备或读取结果与本次请求不匹配。'));}
  toJSON() {const {candidateId, candidateInsertReturned, ...value} = this; return {...value, ...(candidateId === null ? {} : {candidateId}), ...(candidateInsertReturned === null ? {} : {candidateInsertReturned})};}
}
