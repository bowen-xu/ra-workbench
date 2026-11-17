export type VectorErrorKind = 'InvalidInput' | 'EngineLoad' | 'EngineAbiMismatch' | 'EngineProtocol' | 'EngineOperation' | 'WorkerUnavailable';
export class VectorError extends Error {
  constructor(readonly kind: VectorErrorKind, readonly detail = '', options?: ErrorOptions) {
    const message = kind === 'InvalidInput' ? `语义向量索引输入无效：${detail}`
      : kind === 'EngineLoad' ? `必需的语义引擎无法加载：${detail}`
        : kind === 'EngineAbiMismatch' ? '语义引擎 ABI 不兼容'
          : kind === 'EngineProtocol' ? `语义引擎协议响应无效：${detail}`
            : kind === 'EngineOperation' ? `语义引擎操作失败：${detail}` : '语义向量索引后台任务不可用';
    super(message, options); this.name = 'VectorError';
  }
  override toString(): string { return this.message; }
}
