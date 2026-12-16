/** Original operational variants from core/docling/error.rs. */
export type DoclingErrorKind =
  | 'Cancelled' | 'Models' | 'Storage' | 'Database' | 'InvalidSettings' | 'Disabled'
  | 'Disconnected' | 'ManualStartRequired' | 'AppData' | 'File' | 'Start'
  | 'StartupTimeout' | 'Request' | 'ResponseTimeout' | 'InvalidRegistry'
  | 'Incompatible' | 'Unresponsive' | 'InvalidResponse' | 'ParseRunNotFound' | 'Attachment';

export interface ResponseTimeout {
  timeoutMs: bigint;
  requestId: string;
  lastError: string;
  page?: number | undefined;
  cachedPages?: number | undefined;
  totalPages?: number | undefined;
}

const COMMAND_CODES: Record<DoclingErrorKind, string> = {
  Cancelled: 'cancelled', InvalidSettings: 'invalid_settings', Models: 'models_unavailable',
  Disabled: 'disabled', Disconnected: 'disconnected', ManualStartRequired: 'manual_start_required',
  StartupTimeout: 'start_failed', Start: 'start_failed', Request: 'request_failed',
  ResponseTimeout: 'response_timeout', InvalidRegistry: 'invalid_registry', Incompatible: 'incompatible',
  Unresponsive: 'unresponsive', InvalidResponse: 'invalid_response', ParseRunNotFound: 'not_found',
  Attachment: 'attachment_error', Storage: 'storage_error', Database: 'storage_error',
  AppData: 'storage_error', File: 'storage_error',
};

function errorMessage(kind: DoclingErrorKind, detail: string, timeout?: ResponseTimeout): string {
  switch (kind) {
    case 'Cancelled': return 'Docling 解析已终止';
    case 'Models': return `Docling 模型资源不可用：${detail}`;
    case 'Storage': return detail;
    case 'Database': return `Docling 数据库操作失败：${detail}`;
    case 'InvalidSettings': return `Docling 服务配置无效：${detail}`;
    case 'Disabled': return 'Docling 服务未启用';
    case 'Disconnected': return '当前客户端已断开 Docling 服务';
    case 'ManualStartRequired': return 'Docling 服务未连接，请在设置 → 本地服务中手动连接／启动 Docling';
    case 'AppData': return `无法定位应用数据目录：${detail}`;
    case 'File': return `Docling 服务文件操作失败：${detail}`;
    case 'Start': return `无法启动 Docling 服务：${detail}`;
    case 'StartupTimeout': return 'Docling 服务启动超时';
    case 'Request': return `Docling 服务请求失败：${detail}`;
    case 'ResponseTimeout': {
      if (!timeout) throw new TypeError('ResponseTimeout requires the original request identity and last status');
      if (timeout.page !== undefined) {
        return `Docling 第 ${timeout.page} 页解析超时（超过 ${timeout.timeoutMs} 毫秒，任务 ID：${timeout.requestId}）；${timeout.lastError}`;
      }
      return `Docling 解析连续 ${timeout.timeoutMs} 毫秒未收到有效任务状态响应（任务 ID：${timeout.requestId}）；最后状态：${timeout.lastError}`;
    }
    case 'InvalidRegistry': return `Docling 服务 registry 无效：${detail}`;
    case 'Incompatible': return `Docling 服务协议不兼容：${detail}`;
    case 'Unresponsive': return `Docling 服务无响应：${detail}`;
    case 'InvalidResponse': return `Docling 返回了无效响应：${detail}`;
    case 'ParseRunNotFound': return '找不到 Docling 解析记录';
    case 'Attachment': return `无法读取 PDF 附件：${detail}`;
  }
}

export class DoclingError extends Error {
  constructor(readonly kind: DoclingErrorKind, detail = '', options?: { cause?: unknown; timeout?: ResponseTimeout }) {
    super(errorMessage(kind, detail, options?.timeout), { cause: options?.cause });
    this.name = 'DoclingError';
    this.timeout = options?.timeout;
  }
  readonly timeout: ResponseTimeout | undefined;
  override toString(): string { return this.message; }
  static request(cause: unknown): DoclingError { return new DoclingError('Request', String(cause), { cause }); }
  static invalidResponse(cause: unknown): DoclingError { return new DoclingError('InvalidResponse', String(cause), { cause }); }
  static file(cause: unknown): DoclingError { return new DoclingError('File', String(cause), { cause }); }
}

export class DoclingCommandError {
  readonly code: string;
  readonly message: string;
  constructor(error: DoclingError) { this.code = COMMAND_CODES[error.kind]; this.message = error.message; }
  isCancelled(): boolean { return this.code === 'cancelled'; }
}
