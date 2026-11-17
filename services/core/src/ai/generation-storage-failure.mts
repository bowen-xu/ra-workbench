// Original core/ai/generation_storage_failure.rs, Workbench c54f796.
import type {AiError} from './error.mts';
import type {BoundaryFailure} from '../hbs-storage/boundary.mts';
const option = (value: string | null): string => value === null ? 'None' : `Some(${JSON.stringify(value)})`;
export class GenerationStorageUnknown extends Error {
  private constructor(private readonly run: string, readonly objectKind: string, readonly objectId: string | null, readonly phase: string,
    readonly safeCause: string, readonly rollbackCause: string | null, readonly priorCode: string) {
    super(`AI 生成数据保存结果尚未确认，请重启应用后核对原运行 ${run}、${objectKind} ${option(objectId)}；阶段：${phase}；原因：${safeCause}；回滚：${option(rollbackCause)}；原错误码：${priorCode}`);
    this.name = 'GenerationStorageUnknown';
  }
  runId(): string {return this.run;}
  static fromFailure(run: string, objectKind: string, objectId: string | null, failure: BoundaryFailure<AiError>): GenerationStorageUnknown {
    const cause = failure.failure.cause, priorCode = failure.failure.error.code();
    return new GenerationStorageUnknown(run, objectKind, objectId, failure.phase, cause.kind === 'sourceDatabase' ? cause.error.toString() : priorCode,
      failure.rollbackError?.toString() ?? null, priorCode);
  }
  static unsettled(run: string, objectKind: string, phase: string, cause: string): GenerationStorageUnknown {
    return new GenerationStorageUnknown(run, objectKind, null, phase, cause, null, 'data_operation_outcome_unknown');
  }
  override toString(): string {return this.message;}
}
