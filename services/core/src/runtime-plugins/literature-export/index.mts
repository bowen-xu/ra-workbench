// Original literature_export/mod.rs. Core retains capture, cancellation and physical publication.
export * as capture from './capture.mts'; export * as writer from './writer.mts';
export {ResearchExportManager} from './manager.mts'; export {ResearchExportSql} from './resources.mts';
export type {ResearchExportRequest, ResearchExportReport} from './index.wire.mts';
export type ResearchExportErrorKind = 'Storage' | 'Database' | 'Serialization' | 'Io' | 'InvalidTarget' | 'DestinationExists' | 'TooLarge' | 'Busy' | 'Cancelled' | 'TaskFailed' | 'InvalidSnapshot';
const MESSAGES = {InvalidTarget: '所选导出目录不可用', DestinationExists: '同名导出目录已存在，不会覆盖', TooLarge: '研究知识导出超过 100,000 条记录或 64 MiB 安全上限', Busy: '已有研究知识导出正在运行', Cancelled: '研究知识导出已取消，未生成不完整目录', TaskFailed: '研究知识导出任务异常终止', InvalidSnapshot: '研究知识导出数据集范围不匹配'} as const;
export class ResearchExportError extends Error {
  constructor(readonly kind: ResearchExportErrorKind, readonly original?: unknown) {super(kind === 'Storage' ? String(original) : kind === 'Database' ? `研究知识导出数据库读取失败：${original}` : kind === 'Serialization' ? `研究知识导出序列化失败：${original}` : kind === 'Io' ? `研究知识导出文件写入失败：${original}` : MESSAGES[kind]); this.name = 'ResearchExportError';}
  override toString(): string {return this.message;}
}
export class ResearchExportCommandError {
  private constructor(readonly code: string, readonly message: string) {}
  static from(error: ResearchExportError): ResearchExportCommandError {const code = ({InvalidTarget: 'invalid_target', DestinationExists: 'destination_exists', TooLarge: 'too_large', Busy: 'busy', Cancelled: 'operation_cancelled'} as Partial<Record<ResearchExportErrorKind, string>>)[error.kind] ?? 'export_failed'; return new ResearchExportCommandError(code, code === 'export_failed' ? '研究知识导出失败；原始资料未改变，请检查目标目录后重试' : error.message);}
  toJSON() {return {code: this.code, message: this.message};}
}
