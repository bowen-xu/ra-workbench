// Original core/notes/error.rs, c54f796. Preserve command codes and available revision.
import {StorageError} from '../storage/error.mts';
const MESSAGES = {Database: '笔记数据库操作失败', Io: '笔记文件操作失败', InvalidInput: '笔记输入无效',
  NotFound: '找不到笔记对象', CatalogPreparing: 'note_catalog_preparing：笔记搜索元数据正在按批准备。',
  IndexBusy: '笔记索引正在重建', IndexCancelled: '笔记索引重建已取消', IndexFailed: '笔记索引操作失败',
  TransferBusy: '笔记传输任务正在运行', OperationCancelled: '笔记操作已取消', TransferFailed: '笔记传输失败'} as const;
export type NotesErrorKind = keyof typeof MESSAGES | 'Storage' | 'RevisionConflict' | 'CatalogChanged';
export class NotesError extends Error {
  readonly currentRevision: bigint | undefined;
  constructor(readonly kind: NotesErrorKind, detail?: string | bigint | Error) {
    const currentRevision = typeof detail === 'bigint' ? detail : undefined;
    const text = detail instanceof Error ? detail.message : typeof detail === 'string' ? detail : undefined;
    super(kind === 'Storage' ? text : kind === 'RevisionConflict' ? `笔记已被其他操作更新，当前版本为 ${currentRevision}`
      : kind === 'CatalogChanged' ? 'note_catalog_changed：笔记目录已更新，请重新读取列表。'
      : MESSAGES[kind] + (text === undefined ? '' : `：${text}`), detail instanceof Error ? {cause: detail} : undefined);
    this.name = 'NotesError'; this.currentRevision = currentRevision;
  }
  static fromStorage(error: StorageError): NotesError {return new NotesError('Storage', error);}
  static fromDatabase(error: Error): NotesError {return new NotesError('Database', error);}
  static fromIo(error: Error): NotesError {return new NotesError('Io', error);}
}
export interface NotesCommandErrorValue {readonly code: string; readonly message: string; readonly currentRevision?: bigint}
export class NotesCommandError extends Error {
  readonly code: string;
  readonly currentRevision: bigint | undefined;
  constructor(error: NotesError) {
    super(error.message, {cause: error}); this.name = 'NotesCommandError';
    let code: string, revision: bigint | undefined;
    switch (error.kind) {
      case 'InvalidInput': code = 'invalid_input'; break;
      case 'NotFound': code = 'not_found'; break;
      case 'RevisionConflict': case 'CatalogChanged': code = 'revision_conflict'; revision = error.currentRevision; break;
      case 'CatalogPreparing': code = 'catalog_preparing'; break;
      case 'IndexBusy': code = 'index_busy'; break;
      case 'IndexCancelled': case 'OperationCancelled': code = 'operation_cancelled'; break;
      case 'IndexFailed': code = 'index_failed'; break;
      case 'TransferBusy': case 'TransferFailed': code = 'transfer_failed'; break;
      case 'Storage': code = error.cause instanceof StorageError && error.cause.kind === 'QueryWorker' ? 'db_query_worker_failed'
        : error.cause instanceof StorageError && error.cause.kind === 'DatabaseBusy' ? 'database_busy' : 'storage_error'; break;
      default: code = 'storage_error';
    }
    this.code = code; this.currentRevision = revision;
  }
  static from(error: NotesError | StorageError): NotesCommandError {return new NotesCommandError(error instanceof NotesError ? error : NotesError.fromStorage(error));}
  static fromDatabase(error: Error): NotesCommandError {return new NotesCommandError(NotesError.fromDatabase(error));}
  static fromIo(error: Error): NotesCommandError {return new NotesCommandError(NotesError.fromIo(error));}
  toJSON(): NotesCommandErrorValue {return this.currentRevision === undefined ? {code: this.code, message: this.message}
    : {code: this.code, message: this.message, currentRevision: this.currentRevision};}
}
