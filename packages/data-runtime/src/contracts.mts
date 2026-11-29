export interface ReadFence {
  readonly epoch: string;
  readonly position: bigint;
}

export interface LogHead extends ReadFence {
  readonly synced: bigint;
  readonly compacted: bigint;
}

export interface Accepted<Command, Result> extends ReadFence {
  readonly operationId: string;
  readonly fingerprint: string;
  readonly command: Command;
  readonly result: Result;
}

export interface OperationReceipt<Result> {
  readonly operationId: string;
  readonly position: bigint;
  readonly fingerprint: string;
  readonly result: Result;
}

export type Admission<Result> =
  | {readonly kind: 'new'; readonly result: Result}
  | {readonly kind: 'legacy'; readonly result: Result};

export interface ReclaimFence extends ReadFence {
  readonly sqlDurablePosition: bigint;
  readonly retentionSafePosition: bigint;
}

/** Business validation and atomic SQL projection remain application-owned. */
export interface Projector<Command, Result> {
  /** Pure replacements for the original typed Serde bounds, never business validation. */
  commandValue?(command: Command): unknown;
  resultValue?(result: Result): unknown;
  operationId(command: Command): string;
  decodeCommand(value: unknown): Command;
  decodeResult(value: unknown): Result;
  state(): Promise<ReadFence>;
  lookup(operationId: string): Promise<OperationReceipt<Result> | undefined>;
  validate(command: Command, pending: readonly Accepted<Command, Result>[]): Promise<Admission<Result>>;
  applyBatch(records: readonly Accepted<Command, Result>[]): Promise<void>;
  reclaimFence(through: ReadFence): Promise<ReclaimFence | undefined>;
}

export interface WriteOptions {
  readonly mode?: 'automatic' | 'immediate';
  readonly durability?: 'process' | 'device';
}

export interface WriteReceipt<Result> extends ReadFence {
  readonly operationId: string;
  readonly result: Result;
  readonly materialized: boolean;
  readonly replayed: boolean;
  readonly legacy: boolean;
}

export interface CoordinatorConfig {
  readonly materializeRecords: number;
  readonly materializeBytes: number;
  readonly maxPendingRecords: number;
  readonly maxPendingBytes: number;
  readonly maxCommandBytes: number;
  readonly replayBatchRecords: number;
  readonly reclaimAfterRecords: number;
}

export const DEFAULT_COORDINATOR_CONFIG: CoordinatorConfig = {
  materializeRecords: 256,
  materializeBytes: 256 * 1024,
  maxPendingRecords: 4096,
  maxPendingBytes: 64 * 1024 * 1024,
  maxCommandBytes: 32 * 1024 * 1024,
  replayBatchRecords: 4096,
  reclaimAfterRecords: 256,
};

export interface InspectionSnapshot {
  readonly accepted: ReadFence;
  readonly materialized: bigint;
  readonly pendingRecords: number;
  readonly pendingBytes: number;
  readonly blocked: boolean;
  readonly closed: boolean;
}

/** Callback scope keeps admission held while the caller owns its SQL guard. */
export interface AdmissionGuard<Command, Result> {
  projector(): Projector<Command, Result>;
  fence(): ReadFence;
  block(): void;
}

export interface Maintenance {
  readonly compactionSuggested: boolean;
  readonly bytesOnDisk: number;
  readonly logicalBytes: number;
  readonly files: number;
}

export interface LogEntry {
  readonly position: bigint;
  readonly payload: Buffer;
}

export interface DurableLog {
  head(): Promise<LogHead>;
  append(position: bigint, payload: Buffer, device: boolean): Promise<void>;
  readRange(start: bigint, records: number, bytes: number): Promise<readonly LogEntry[]>;
  sync(): Promise<bigint>;
  compact(through: bigint): Promise<void>;
  maintenanceDue(): Promise<boolean>;
  maintenanceHint(): Promise<{readonly due: boolean; readonly extent: number; readonly stepBytes: number}>;
  purge(): Promise<Maintenance>;
  close(): Promise<void>;
}

export class DataRuntimeError extends Error {
  readonly code: string;
  readonly epoch: string | undefined;
  readonly position: string | undefined;
  readonly operationId: string | undefined;
  readonly underlyingCode: string | undefined;
  /** Native SQL operation that produced the wrapped failure, when available. */
  readonly underlyingOperation: string | undefined;
  /** SQLite extended result code, when the wrapped native error exposes errno. */
  readonly underlyingExtendedCode: number | undefined;

  constructor(code: string, details: {
    epoch?: string;
    position?: bigint;
    operationId?: string;
    phase?: string;
    cause?: unknown;
  } = {}) {
    const causeCode = details.cause instanceof DataRuntimeError
      ? details.cause.underlyingCode ?? details.cause.code
      : nativeErrorCode(details.cause);
    const causeOperation = details.cause instanceof DataRuntimeError
      ? details.cause.underlyingOperation
      : nativeErrorOperation(details.cause);
    const causeExtendedCode = details.cause instanceof DataRuntimeError
      ? details.cause.underlyingExtendedCode
      : nativeErrorExtendedCode(details.cause);
    const fields = [code, details.phase, details.epoch, details.position?.toString(),
      details.operationId, causeCode].filter(value => value !== undefined);
    super(fields.join(' '), {cause: details.cause});
    this.name = 'DataRuntimeError';
    this.code = code;
    this.epoch = details.epoch;
    this.position = details.position?.toString();
    this.operationId = details.operationId;
    this.underlyingCode = causeCode;
    this.underlyingOperation = causeOperation;
    this.underlyingExtendedCode = causeExtendedCode;
  }
}

function nativeErrorCode(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || !('code' in value)) return undefined;
  return typeof value.code === 'string' && /^[A-Z0-9_]+$/.test(value.code) ? value.code : undefined;
}

function nativeErrorOperation(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || !('operation' in value)) return undefined;
  return typeof value.operation === 'string' && value.operation.length > 0 ? value.operation : undefined;
}

function nativeErrorExtendedCode(value: unknown): number | undefined {
  if (typeof value !== 'object' || value === null || !('errno' in value)) return undefined;
  return typeof value.errno === 'number' && Number.isSafeInteger(value.errno) && value.errno >= 0 ? value.errno : undefined;
}

export function validIdentity(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
    && value !== '00000000-0000-0000-0000-000000000000';
}
