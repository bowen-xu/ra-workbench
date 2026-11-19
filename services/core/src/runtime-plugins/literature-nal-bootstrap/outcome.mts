// Original nal_bootstrap/outcome.rs. A failed rollback remains unknown, never a retry receipt.
import type {BootstrapPhaseV1, BootstrapRejectionV1} from '@research-assistant/workbench-backend-sdk/nal-bootstrap';
import type {SafeDatabaseError} from '../native/safe-database-error.mts';
import type {CaptureError} from './error.mts';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {BootstrapProblemSerde, BootstrapFailureSerde} from './outcome.wire.mts';
export type FailureContext = 'network' | 'import' | 'repair';
export type BootstrapCause = {kind: 'capture'; diagnostic: CaptureError} | {kind: 'database'; diagnostic: SafeDatabaseError} | {kind: 'owner'; diagnostic: string} | {kind: 'rejected'; diagnostic: BootstrapRejectionV1} | {kind: 'invalidStructure'} | {kind: 'missingConcept'} | {kind: 'invalidBinding'; diagnostic: string};
export type {BootstrapOutcome} from './outcome.wire.mts';
import type {BootstrapOutcome} from './outcome.wire.mts';
export class BootstrapProblem {
  constructor(readonly phase: BootstrapPhaseV1, readonly context: FailureContext, readonly cause: BootstrapCause) {}
  clone(): BootstrapProblem {
    const cause: BootstrapCause = this.cause.kind === 'capture' ? {kind: 'capture', diagnostic: this.cause.diagnostic.clone()}
      : this.cause.kind === 'database' ? {kind: 'database', diagnostic: this.cause.diagnostic.clone()} : {...this.cause};
    return new BootstrapProblem(this.phase, this.context, cause);
  }
  static capture(phase: BootstrapPhaseV1, context: FailureContext, cause: CaptureError): BootstrapProblem {return new BootstrapProblem(phase, context, {kind: 'capture', diagnostic: cause});}
  static binding(phase: BootstrapPhaseV1, reason: string): BootstrapProblem {return new BootstrapProblem(phase, 'network', {kind: 'invalidBinding', diagnostic: reason});}
  static structure(phase: BootstrapPhaseV1): BootstrapProblem {return new BootstrapProblem(phase, 'network', {kind: 'invalidStructure'});}
  code(): string {if (this.cause.kind === 'invalidBinding') return 'plugin_host_response_mismatch'; if (this.changed()) return 'plugin_data_snapshot_changed'; if (this.context !== 'network' || ['rejected', 'invalidStructure', 'missingConcept'].includes(this.cause.kind)) return 'invalid_input'; return 'storage_error';}
  private changed(): boolean {return this.cause.kind === 'capture' && this.cause.diagnostic.kind === 'snapshotChanged';}
  toString(): string {
    if (this.cause.kind === 'invalidBinding') return '关系网络准备结果与本次调用不匹配。'; if (this.changed()) return '关系网络准备期间发生变化，请重新读取。';
    if (this.context === 'import') return '旧归类概念迁移失败；原数据保持不变'; if (this.context === 'repair') return '旧领域关系修正失败；原数据保持不变';
    if (this.cause.kind === 'invalidStructure' || this.cause.kind === 'rejected') return '关系数据结构无效'; if (this.cause.kind === 'missingConcept') return '概念已不存在，请刷新'; return '关系存储失败，请重试';
  }
  toJSON(): JsonValue {return writeShape(BootstrapProblemSerde.shape, {phase: this.phase, context: this.context, cause: this.cause});}
}
export class BootstrapFailure extends Error {
  constructor(readonly problem: BootstrapProblem, public outcome: BootstrapOutcome, public rollbackError: SafeDatabaseError | null = null) {super('nal bootstrap failed'); this.name = 'BootstrapFailure';}
  override toString(): string {return this.outcome.status === 'unknown' ? '关系网络提交或回滚结果未知，禁止自动重试。' : this.problem.toString();}
  toJSON(): JsonValue {return writeShape(BootstrapFailureSerde.shape, {problem: this.problem, outcome: this.outcome, rollbackError: this.rollbackError});}
}
