// Original literature_attachments/failure.rs. Safe causes retain the exact returned write prefix.
import {PluginDataError} from '../../data-interface/plugin-resources.mts';
import {DataError} from '../../data-interface/error.mts';
import {StorageError} from '../../storage/error.mts';
import {PdfObjectError} from '../../content/pdf-objects.mts';
import {StoredObjectReadError} from '../../content/stored-read.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
export type AttachmentSql = 'notStarted' | 'statementFailed' | 'returned' | 'rolledBack' | 'committed' | 'unknown';
export const AttachmentSql = {NotStarted: 'notStarted', StatementFailed: 'statementFailed', Returned: 'returned', RolledBack: 'rolledBack', Committed: 'committed', Unknown: 'unknown'} as const;
export class AttachmentProgress {
  sql: AttachmentSql = 'notStarted'; attachmentId: string | null = null; contentPublishReturned = false; attachmentInsertReturned = false; duplicateInsertReturns = 0n;
  constructor(public phase: string) {}
  clone(): AttachmentProgress {return Object.assign(new AttachmentProgress(this.phase), this);}
  fail(code: string, message: string): AttachmentFailure {return new AttachmentFailure(this.clone(), code, message);}
  missing(): AttachmentFailure {return this.fail('not_found', '找不到文献或附件');}
  sqlError(cause: unknown): AttachmentFailure {const safe = SafeDatabaseError.sql(this.phase, cause), failure = this.fail('storage_error', `文献数据库操作失败：${safe}`); failure.database = safe; return failure;}
  data(cause: unknown): AttachmentFailure {if (!(cause instanceof PluginDataError)) throw cause; const failure = this.fail('storage_error', `文献数据库操作失败：${cause.safeCause}`); failure.data = cause; return failure;}
  io(cause: unknown): AttachmentFailure {return this.fail('storage_error', `文件操作失败：${cause instanceof Error ? cause.message : String(cause)}`);}
  stored(cause: unknown): AttachmentFailure {if (!(cause instanceof StoredObjectReadError)) throw cause; return cause.kind === 'io' ? this.io(cause.cause) : cause.kind === 'missing_file' ? this.fail('not_found', '附件文件已不存在') : this.fail('storage_error', '附件存储路径不安全');}
  pdf(cause: unknown): AttachmentFailure {if (!(cause instanceof PdfObjectError)) throw cause; switch (cause.kind) {case 'Io': return this.io(cause.original); case 'Database': return this.sqlError(cause.original); case 'InvalidPdf': return this.fail('invalid_input', `不是有效的 PDF 文件：${String(cause.original)}`); case 'UnsafeStoredObject': return this.fail('storage_error', '附件存储路径不安全');}}
  owner(cause: unknown): AttachmentFailure {
    if (!(cause instanceof StorageError)) throw cause;
    if (cause.kind === 'Database') return this.sqlError(cause.cause);
    if (cause.kind === 'DataInterface' && cause.cause instanceof DataError) {
      const error = cause.cause; if (error.kind === 'Sql') return this.sqlError(error.cause);
      return this.fail('storage_error', `Core数据拥有者不可用：${({Unavailable: 'DATA_RUNTIME_UNAVAILABLE', Pair: 'DATA_RUNTIME_PAIR_INVALID', Log: 'DATA_RUNTIME_LOG', Admission: 'DATA_RUNTIME_ADMISSION'} as const)[error.kind]}`);
    }
    return cause.kind === 'QueryWorker' ? this.fail('db_query_worker_failed', '附件查询工作线程未结算。') : this.fail('storage_error', String(cause));
  }
}
export class AttachmentFailure extends Error {
  data: PluginDataError | null = null; database: SafeDatabaseError | null = null; rollback: SafeDatabaseError | null = null;
  constructor(readonly progress: AttachmentProgress, readonly code: string, message: string) {super(message); this.name = 'AttachmentFailure';}
  toJSON() {return {...this.progress, code: this.code, message: this.message, ...(this.data === null ? {} : {data: this.data.toJSON()}), ...(this.database === null ? {} : {database: this.database.toJSON()}), ...(this.rollback === null ? {} : {rollback: this.rollback.toJSON()})};}
  native(): NativeHostError {
    const prefix = this.progress.sql === 'unknown' ? '附件操作结果未知，禁止自动重试。' : this.progress.sql === 'committed' ? '附件操作已有提交，请刷新核对，禁止自动重放。' : this.progress.attachmentInsertReturned ? '附件写入已返回，可能已有持久前缀，请刷新核对，禁止自动重放。' : this.progress.phase === 'content-publish' ? '附件文件可能已写入，文件发布未完整返回，请刷新核对，禁止自动重放。' : '';
    const error = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, this.code, prefix + this.message); error.dataError = this.data?.clone() ?? null; error.attachments = this; return error;
  }
  static unknown(phase: string): AttachmentFailure {const progress = new AttachmentProgress(phase); progress.sql = 'unknown'; return progress.fail('db_query_worker_failed', '附件工作线程未结算。');}
}
