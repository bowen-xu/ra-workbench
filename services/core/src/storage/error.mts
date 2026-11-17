/** Original storage.rs StorageError; safe causes remain attached to the owning failure. */
export type StorageErrorKind = 'UnsafeDataEnvironment' | 'AppData' | 'CreateDirectory' | 'Database'
  | 'MigrationIntegrity' | 'DatabaseBusy' | 'QueryWorker' | 'NativeStartup' | 'DiskSpace'
  | 'DataInterface' | 'InsufficientDiskSpace';
const messages: Record<StorageErrorKind, string> = {
  UnsafeDataEnvironment: '应用数据环境配置不安全', AppData: '无法定位应用数据目录',
  CreateDirectory: '无法创建应用数据目录', Database: '数据库操作失败',
  MigrationIntegrity: '数据库迁移完整性检查失败', DatabaseBusy: '数据库正被另一个操作占用',
  QueryWorker: '数据库查询工作线程失败', NativeStartup: '文献插件启动恢复失败',
  DiskSpace: '无法读取对象存储可用空间', DataInterface: '数据接口失败',
  InsufficientDiskSpace: '对象存储可用空间不足（需要保留至少 512 MiB 安全余量）',
};
export class StorageError extends Error {
  readonly kind: StorageErrorKind;
  readonly code: string;
  constructor(kind: StorageErrorKind, detail = '', cause?: unknown) {
    super(messages[kind] + (detail ? '：' + detail : ''), {cause});
    this.name = 'StorageError'; this.kind = kind;
    this.code = /^DATA_[A-Z0-9_]+/.exec(detail)?.[0] ?? 'STORAGE_' + kind.replace(/[A-Z]/g, (c, i: number) => (i ? '_' : '') + c).toUpperCase();
  }
}
