import {existsSync} from 'node:fs';
import {readdir, stat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import koffi from 'koffi';
import {DataRuntimeError, validIdentity} from './contracts.mts';
import type {DurableLog, LogEntry, LogHead, Maintenance} from './contracts.mts';
import {MAX_POSITION} from './envelope.mts';
import {LogError} from './error.mts';
import type {ExtentUsage} from './extent.mts';
import type {LogIoCounters, LogIoSnapshot} from './io-counters.mts';
import type {SharedQuota, SharedReservation} from './shared-quota.mts';

export type LogFaultPhase = 'beforeAppend' | 'afterAppendCommit' | 'beforeSyncCommit'
  | 'afterSyncCommit' | 'beforeCompactCommit' | 'afterCompactCommit';

export interface RaftLogOptions {
  readonly epoch?: string;
  /**
   * - `undefined`: open an existing log directory (fails with `data_missing_log` if absent/empty).
   * - `'fresh'`: initialize a brand-new log directory (fails with `data_invalid_pairing` if non-empty).
   * - `'preparing'`: recover or initialize an empty SQL `preparing` bootstrap pair.
   * - `'open'`: open an existing log or initialize a new directory (original Rust `RaftLog::open` semantics).
   */
  readonly initialize?: 'fresh' | 'preparing' | 'open';
  readonly targetFileBytes?: number;
  readonly purgeThresholdBytes?: number;
  readonly rewriteThresholdBytes?: number;
  readonly maxManagedBytes?: number;
  readonly maintenanceReserveBytes?: number;
  /** Optional persistent cross-process admission ledger. */
  readonly sharedQuota?: SharedQuota;
  /** Test hooks surround actual native transactions and never replace storage. */
  readonly fault?: (phase: LogFaultPhase) => void | Promise<void>;
  /** Optional observer owned by a test/application benchmark; never owns the log. */
  readonly ioCounters?: LogIoCounters;
}

export interface MaterializedPrefixProof {
  readonly epoch: string;
  readonly position: bigint;
  readonly sqlDurablePosition: bigint;
  readonly retentionSafePosition: bigint;
  readonly migrationId: string;
  readonly snapshotSha256: string;
}

export interface MaterializedPrefixAnchor {
  readonly migrationId: string;
  readonly snapshotSha256: string;
  readonly position: bigint;
}

interface FfiErrorPayload {
  readonly kind: string;
  readonly message: string;
  readonly operation?: string;
  readonly used?: string;
  readonly reserved?: string;
  readonly requested?: string;
  readonly limit?: string;
}

interface NativeBindings {
  readonly free: (ptr: unknown, len: number) => void;
  readonly open: (req: Uint8Array, reqLen: number, outHandle: [unknown], outErrPtr: [unknown], outErrLen: [number]) => number;
  readonly restorePrefix: (req: Uint8Array, reqLen: number, outHandle: [unknown], outErrPtr: [unknown], outErrLen: [number]) => number;
  readonly head: (handle: unknown, outPtr: [unknown], outLen: [number], outErrPtr: [unknown], outErrLen: [number]) => number;
  readonly importAnchor: (handle: unknown, outPtr: [unknown], outLen: [number], outErrPtr: [unknown], outErrLen: [number]) => number;
  readonly append: (handle: unknown, position: bigint, payload: Uint8Array, payloadLen: number, sync: number, outErrPtr: [unknown], outErrLen: [number]) => number;
  readonly readRange: (handle: unknown, start: bigint, maxRecords: number, maxBytes: number, outPtr: [unknown], outLen: [number], outErrPtr: [unknown], outErrLen: [number]) => number;
  readonly sync: (handle: unknown, outPosition: [bigint], outErrPtr: [unknown], outErrLen: [number]) => number;
  readonly compact: (handle: unknown, through: bigint, sync: number, outErrPtr: [unknown], outErrLen: [number]) => number;
  readonly maintenanceHint: (handle: unknown, outPtr: [unknown], outLen: [number], outErrPtr: [unknown], outErrLen: [number]) => number;
  readonly purge: (handle: unknown, outPtr: [unknown], outLen: [number], outErrPtr: [unknown], outErrLen: [number]) => number;
  readonly extentUsage: (handle: unknown, outPtr: [unknown], outLen: [number], outErrPtr: [unknown], outErrLen: [number]) => number;
  readonly ioSnapshot: (handle: unknown, outPtr: [unknown], outLen: [number], outErrPtr: [unknown], outErrLen: [number]) => number;
  readonly backup: (handle: unknown, dest: Uint8Array, destLen: number, outErrPtr: [unknown], outErrLen: [number]) => number;
  readonly close: (handle: unknown, outErrPtr: [unknown], outErrLen: [number]) => number;
  readonly drop: (handle: unknown) => void;
}

let cachedNative: NativeBindings | undefined;

function libraryFilename(): string {
  if (process.platform === 'darwin') return 'libresearch_raft_log.dylib';
  if (process.platform === 'win32') return 'research_raft_log.dll';
  return 'libresearch_raft_log.so';
}

function resolveLibraryPath(): string {
  const override = process.env.RESEARCH_ASSISTANT_RAFT_LOG_LIBRARY;
  if (override !== undefined && override.length > 0) return override;
  const name = libraryFilename();
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(here, 'native', name),
    path.resolve(here, '../lib/native', name),
    path.resolve(here, '../native/target/release', name),
    path.resolve(here, '../native/target/debug', name),
    path.resolve(process.cwd(), 'packages/data-runtime/lib/native', name),
    path.resolve(process.cwd(), 'ra-workbench/packages/data-runtime/lib/native', name),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new DataRuntimeError('data_log_open_failed', {
    phase: 'native_library_missing',
    cause: new Error(`Native raft-engine library ${name} not found. Searched: ${candidates.join(', ')}`),
  });
}

function native(): NativeBindings {
  if (cachedNative !== undefined) return cachedNative;
  const lib = koffi.load(resolveLibraryPath());
  const outPtr = koffi.out(koffi.pointer('void *'));
  const outSize = koffi.out(koffi.pointer('size_t'));
  const outU64 = koffi.out(koffi.pointer('uint64_t'));
  const bytesIn = 'const uint8_t *';
  cachedNative = {
    free: lib.func('ra_raft_log_free', 'void', ['void *', 'size_t']),
    open: lib.func('ra_raft_log_open', 'int', [bytesIn, 'size_t', outPtr, outPtr, outSize]),
    restorePrefix: lib.func('ra_raft_log_restore_prefix', 'int', [bytesIn, 'size_t', outPtr, outPtr, outSize]),
    head: lib.func('ra_raft_log_head', 'int', ['void *', outPtr, outSize, outPtr, outSize]),
    importAnchor: lib.func('ra_raft_log_import_anchor', 'int', ['void *', outPtr, outSize, outPtr, outSize]),
    append: lib.func('ra_raft_log_append', 'int', ['void *', 'uint64_t', bytesIn, 'size_t', 'uint8_t', outPtr, outSize]),
    readRange: lib.func('ra_raft_log_read_range', 'int', ['void *', 'uint64_t', 'size_t', 'size_t', outPtr, outSize, outPtr, outSize]),
    sync: lib.func('ra_raft_log_sync', 'int', ['void *', outU64, outPtr, outSize]),
    compact: lib.func('ra_raft_log_compact', 'int', ['void *', 'uint64_t', 'uint8_t', outPtr, outSize]),
    maintenanceHint: lib.func('ra_raft_log_maintenance_hint', 'int', ['void *', outPtr, outSize, outPtr, outSize]),
    purge: lib.func('ra_raft_log_purge', 'int', ['void *', outPtr, outSize, outPtr, outSize]),
    extentUsage: lib.func('ra_raft_log_extent_usage', 'int', ['void *', outPtr, outSize, outPtr, outSize]),
    ioSnapshot: lib.func('ra_raft_log_io_snapshot', 'int', ['void *', outPtr, outSize, outPtr, outSize]),
    backup: lib.func('ra_raft_log_backup', 'int', ['void *', bytesIn, 'size_t', outPtr, outSize]),
    close: lib.func('ra_raft_log_close', 'int', ['void *', outPtr, outSize]),
    drop: lib.func('ra_raft_log_drop', 'void', ['void *']),
  };
  return cachedNative;
}

function readOwnedBytes(ptr: unknown, len: number): Buffer {
  if (ptr === null || ptr === undefined || len === 0) return Buffer.alloc(0);
  try {
    const view = koffi.decode(ptr, 'uint8_t', len) as Uint8Array;
    return Buffer.from(view);
  } finally {
    native().free(ptr, len);
  }
}

function decodeFfiError(ptr: unknown, len: number): FfiErrorPayload {
  const raw = readOwnedBytes(ptr, len);
  if (raw.length === 0) return {kind: 'Internal', message: 'native raft-engine error without details'};
  try {
    return JSON.parse(raw.toString('utf8')) as FfiErrorPayload;
  } catch {
    return {kind: 'Internal', message: raw.toString('utf8')};
  }
}

function toLogError(error: FfiErrorPayload): LogError {
  switch (error.kind) {
    case 'CapacityNotAccepted':
      return new LogError('CapacityNotAccepted', {
        used: error.used === undefined ? 0n : BigInt(error.used),
        reserved: error.reserved === undefined ? 0n : BigInt(error.reserved),
        requested: error.requested === undefined ? 0n : BigInt(error.requested),
        limit: error.limit === undefined ? 0n : BigInt(error.limit),
        reason: error.message,
      });
    case 'InvalidArgument': return new LogError('InvalidArgument', {reason: error.message});
    case 'EpochMismatch': return new LogError('EpochMismatch', {reason: error.message});
    case 'Corrupt': return new LogError('Corrupt', {reason: error.message});
    case 'Compacted': return new LogError('Compacted', {reason: error.message});
    case 'Poisoned': return new LogError('Poisoned', {reason: error.message});
    case 'EnginePanic': return new LogError('EnginePanic', {operation: error.operation ?? 'raft-engine', reason: error.message});
    case 'Engine': return new LogError('Engine', {operation: error.operation ?? 'raft-engine', reason: error.message});
    case 'Io': return new LogError('Io', {operation: error.operation ?? 'raft-engine', reason: error.message});
    case 'RecordTooLarge': return new LogError('RecordTooLarge', {reason: error.message});
    case 'Encoding': return new LogError('Encoding', {operation: error.operation ?? 'raft-engine', reason: error.message});
    default: return new LogError('Engine', {operation: error.operation ?? 'raft-engine', reason: error.message});
  }
}

function mapOperationError(
  phase: 'open' | 'restore' | 'head' | 'append' | 'read' | 'sync' | 'compact' | 'purge' | 'maintenance' | 'backup',
  error: FfiErrorPayload,
  context: {readonly epoch?: string; readonly position?: bigint} = {},
): Error {
  const cause = toLogError(error);
  if (phase === 'read') return cause;
  switch (error.kind) {
    case 'EpochMismatch':
      return new DataRuntimeError('data_epoch_mismatch', {...context, cause});
    case 'MissingLog':
      return new DataRuntimeError('data_missing_log', {...context, cause});
    case 'InvalidPairing':
      return new DataRuntimeError('data_invalid_pairing', {...context, cause});
    case 'InvalidPrefixProof':
      return new DataRuntimeError('data_invalid_prefix_proof', {...context, cause});
    case 'ImportIdentityConflict':
      return new DataRuntimeError('data_import_identity_conflict', {...context, cause});
    case 'CapacityNotAccepted':
      return new DataRuntimeError('data_capacity_not_accepted', {...context, cause});
    case 'Corrupt':
      return new DataRuntimeError('data_corrupt_log', {...context, cause});
    case 'Poisoned':
      return new DataRuntimeError('data_recovery_required', {...context, cause});
    case 'InvalidArgument':
      if (phase === 'open') return new DataRuntimeError('data_invalid_configuration', {...context, cause});
      if (phase === 'restore') return new DataRuntimeError('data_invalid_prefix_proof', {...context, cause});
      return new DataRuntimeError('data_invalid_fence', {...context, cause});
    default:
      if (phase === 'open' || phase === 'restore') return new DataRuntimeError('data_log_open_failed', {...context, cause});
      if (phase === 'append') return new DataRuntimeError('data_commit_unknown', {...context, cause});
      if (phase === 'sync') return new DataRuntimeError('data_log_sync_unknown', {...context, cause});
      if (phase === 'compact' || phase === 'purge') return new DataRuntimeError('data_reclaim_unknown', {...context, cause});
      if (phase === 'head') return new DataRuntimeError('data_corrupt_log', {...context, cause});
      return cause;
  }
}

function readFramedEntries(buffer: Buffer): LogEntry[] {
  if (buffer.length < 4) throw new LogError('Corrupt', {reason: 'truncated framed read response'});
  const count = buffer.readUInt32LE(0);
  let offset = 4;
  const entries: LogEntry[] = [];
  for (let index = 0; index < count; index++) {
    if (offset + 12 > buffer.length) throw new LogError('Corrupt', {reason: 'truncated framed record header'});
    const position = buffer.readBigUInt64LE(offset);
    const length = buffer.readUInt32LE(offset + 8);
    offset += 12;
    if (offset + length > buffer.length) throw new LogError('Corrupt', {reason: 'truncated framed record payload'});
    entries.push({position, payload: Buffer.from(buffer.subarray(offset, offset + length))});
    offset += length;
  }
  return entries;
}

const handleRegistry = new FinalizationRegistry<unknown>(handle => {
  try {native().drop(handle);} catch {}
});

/** Native Rust `raft-engine` 0.4.2 log adapter implementing `DurableLog`. */
export class RaftLog implements DurableLog {
  private handle: unknown;
  private readonly directory: string;
  private readonly options: RaftLogOptions;
  private readonly targetFileBytes: number;
  private poisoned = false;
  private closed = false;

  private constructor(handle: unknown, directory: string, options: RaftLogOptions) {
    this.handle = handle;
    this.directory = directory;
    this.options = options;
    this.targetFileBytes = options.targetFileBytes ?? 4 * 1024 * 1024;
    handleRegistry.register(this, handle, this);
    this.syncIoCounters();
  }

  static async open(directory: string, options: RaftLogOptions = {}): Promise<RaftLog> {
    if (options.epoch !== undefined && !validIdentity(options.epoch)) {
      throw new DataRuntimeError('data_epoch_mismatch');
    }
    const mode = options.initialize ?? 'existing';
    const request = Buffer.from(JSON.stringify({
      path: directory,
      expectedEpoch: options.epoch,
      mode,
      targetFileBytes: options.targetFileBytes,
      purgeThresholdBytes: options.purgeThresholdBytes,
      rewriteThresholdBytes: options.rewriteThresholdBytes,
      maxManagedFileBytes: options.maxManagedBytes,
      maintenanceReserveBytes: options.maintenanceReserveBytes,
    }));
    const outHandle: [unknown] = [null];
    const outErrPtr: [unknown] = [null];
    const outErrLen: [number] = [0];
    const status = native().open(request, request.length, outHandle, outErrPtr, outErrLen);
    if (status !== 0) {
      throw mapOperationError('open', decodeFfiError(outErrPtr[0], outErrLen[0]),
        options.epoch === undefined ? {} : {epoch: options.epoch});
    }
    return new RaftLog(outHandle[0], directory, options);
  }

  /** Restore only a proven FULL SQL prefix. Repeated recovery binds to its original identity. */
  static async restoreMaterializedPrefix(
    directory: string,
    proof: MaterializedPrefixProof,
    options: Omit<RaftLogOptions, 'epoch' | 'initialize'> = {},
  ): Promise<RaftLog> {
    if (!validIdentity(proof.epoch) || !validIdentity(proof.migrationId)
      || !/^[0-9a-f]{64}$/.test(proof.snapshotSha256) || proof.position < 0n
      || proof.position > MAX_POSITION || proof.sqlDurablePosition < proof.position
      || proof.retentionSafePosition < proof.position) {
      throw new DataRuntimeError('data_invalid_prefix_proof');
    }
    const request = Buffer.from(JSON.stringify({
      path: directory,
      epoch: proof.epoch,
      position: proof.position.toString(),
      sqlDurablePosition: proof.sqlDurablePosition.toString(),
      retentionSafePosition: proof.retentionSafePosition.toString(),
      migrationId: proof.migrationId,
      snapshotSha256: proof.snapshotSha256,
      targetFileBytes: options.targetFileBytes,
      purgeThresholdBytes: options.purgeThresholdBytes,
      rewriteThresholdBytes: options.rewriteThresholdBytes,
      maxManagedFileBytes: options.maxManagedBytes,
      maintenanceReserveBytes: options.maintenanceReserveBytes,
    }));
    const outHandle: [unknown] = [null];
    const outErrPtr: [unknown] = [null];
    const outErrLen: [number] = [0];
    const status = native().restorePrefix(request, request.length, outHandle, outErrPtr, outErrLen);
    if (status !== 0) {
      throw mapOperationError('restore', decodeFfiError(outErrPtr[0], outErrLen[0]), {epoch: proof.epoch});
    }
    return new RaftLog(outHandle[0], directory, {...options, epoch: proof.epoch});
  }

  path(): string {return this.directory;}

  ioSnapshot(): LogIoSnapshot {
    if (this.handle === null || this.handle === undefined) {
      return this.options.ioCounters?.snapshot() ?? {writeCalls: 0n, writeBytes: 0n, writeErrors: 0n, syncCalls: 0n, syncErrors: 0n};
    }
    const outPtr: [unknown] = [null];
    const outLen: [number] = [0];
    const outErrPtr: [unknown] = [null];
    const outErrLen: [number] = [0];
    const status = native().ioSnapshot(this.handle, outPtr, outLen, outErrPtr, outErrLen);
    if (status !== 0) {
      throw mapOperationError('maintenance', decodeFfiError(outErrPtr[0], outErrLen[0]));
    }
    const raw = JSON.parse(readOwnedBytes(outPtr[0], outLen[0]).toString('utf8')) as {
      writeCalls: string; writeBytes: string; writeErrors: string; syncCalls: string; syncErrors: string;
    };
    return {
      writeCalls: BigInt(raw.writeCalls),
      writeBytes: BigInt(raw.writeBytes),
      writeErrors: BigInt(raw.writeErrors),
      syncCalls: BigInt(raw.syncCalls),
      syncErrors: BigInt(raw.syncErrors),
    };
  }

  async extentUsage(): Promise<ExtentUsage> {
    this.ensureReady();
    const outPtr: [unknown] = [null];
    const outLen: [number] = [0];
    const outErrPtr: [unknown] = [null];
    const outErrLen: [number] = [0];
    const status = native().extentUsage(this.handle, outPtr, outLen, outErrPtr, outErrLen);
    if (status !== 0) {
      throw mapOperationError('maintenance', decodeFfiError(outErrPtr[0], outErrLen[0]));
    }
    const raw = JSON.parse(readOwnedBytes(outPtr[0], outLen[0]).toString('utf8')) as {
      managedFileExtentBytes: string; reservedBytes: string; hardLimitBytes: string;
      maintenanceReserveBytes: string; managedFiles: number;
    };
    return {
      managedFileExtentBytes: BigInt(raw.managedFileExtentBytes),
      reservedBytes: BigInt(raw.reservedBytes),
      hardLimitBytes: BigInt(raw.hardLimitBytes),
      maintenanceReserveBytes: BigInt(raw.maintenanceReserveBytes),
      managedFiles: raw.managedFiles,
    };
  }

  async importAnchor(): Promise<MaterializedPrefixAnchor | undefined> {
    this.ensureReady();
    const outPtr: [unknown] = [null];
    const outLen: [number] = [0];
    const outErrPtr: [unknown] = [null];
    const outErrLen: [number] = [0];
    const status = native().importAnchor(this.handle, outPtr, outLen, outErrPtr, outErrLen);
    if (status !== 0) {
      this.poisoned = true;
      throw mapOperationError('head', decodeFfiError(outErrPtr[0], outErrLen[0]));
    }
    const parsed = JSON.parse(readOwnedBytes(outPtr[0], outLen[0]).toString('utf8')) as null | {
      migrationId: string; snapshotSha256: string; position: string;
    };
    if (parsed === null) return undefined;
    return {migrationId: parsed.migrationId, snapshotSha256: parsed.snapshotSha256, position: BigInt(parsed.position)};
  }

  async head(): Promise<LogHead> {
    this.ensureReady();
    const outPtr: [unknown] = [null];
    const outLen: [number] = [0];
    const outErrPtr: [unknown] = [null];
    const outErrLen: [number] = [0];
    const status = native().head(this.handle, outPtr, outLen, outErrPtr, outErrLen);
    if (status !== 0) {
      this.poisoned = true;
      throw mapOperationError('head', decodeFfiError(outErrPtr[0], outErrLen[0]));
    }
    const raw = JSON.parse(readOwnedBytes(outPtr[0], outLen[0]).toString('utf8')) as {
      epoch: string; position: string; synced: string; compacted: string;
    };
    return {
      epoch: raw.epoch,
      position: BigInt(raw.position),
      synced: BigInt(raw.synced),
      compacted: BigInt(raw.compacted),
    };
  }

  async append(position: bigint, payload: Buffer, device: boolean): Promise<void> {
    this.ensureReady();
    if (position < 1n || position > MAX_POSITION) {
      throw new DataRuntimeError('data_invalid_fence', {position});
    }
    const head = await this.head();
    if (position !== head.position + 1n) {
      throw new DataRuntimeError('data_invalid_fence', {epoch: head.epoch, position});
    }
    let sharedReservation: SharedReservation | undefined;
    const reservationBytes = BigInt(payload.length + this.targetFileBytes + 64 * 1024);
    try {
      sharedReservation = await this.options.sharedQuota?.reserve(reservationBytes, 'admission');
    } catch (cause) {
      throw new DataRuntimeError('data_capacity_not_accepted', {epoch: head.epoch, position, cause});
    }
    try {
      await this.options.fault?.('beforeAppend');
      const outErrPtr: [unknown] = [null];
      const outErrLen: [number] = [0];
      const status = native().append(this.handle, position, payload, payload.length, device ? 1 : 0, outErrPtr, outErrLen);
      this.syncIoCounters();
      if (status !== 0) {
        const ffiError = decodeFfiError(outErrPtr[0], outErrLen[0]);
        if (ffiError.kind !== 'CapacityNotAccepted' && ffiError.kind !== 'InvalidArgument') {
          this.poisoned = true;
        }
        throw mapOperationError('append', ffiError, {epoch: head.epoch, position});
      }
      await this.observeSharedDirectory();
      await this.options.fault?.('afterAppendCommit');
    } catch (cause) {
      if (cause instanceof DataRuntimeError) throw cause;
      this.poisoned = true;
      throw new DataRuntimeError('data_commit_unknown', {epoch: head.epoch, position, cause});
    } finally {
      await sharedReservation?.close();
    }
  }

  async readRange(start: bigint, records: number, bytes: number): Promise<readonly LogEntry[]> {
    this.ensureReady();
    if (start < 1n || start > MAX_POSITION || records < 1 || bytes < 1
      || !Number.isSafeInteger(records) || !Number.isSafeInteger(bytes)) {
      throw new LogError('InvalidArgument', {reason: 'read bounds must be nonzero'});
    }
    const outPtr: [unknown] = [null];
    const outLen: [number] = [0];
    const outErrPtr: [unknown] = [null];
    const outErrLen: [number] = [0];
    const status = native().readRange(this.handle, start, records, bytes, outPtr, outLen, outErrPtr, outErrLen);
    this.syncIoCounters();
    if (status !== 0) {
      const ffiError = decodeFfiError(outErrPtr[0], outErrLen[0]);
      if (ffiError.kind !== 'RecordTooLarge' && ffiError.kind !== 'Compacted' && ffiError.kind !== 'InvalidArgument') {
        this.poisoned = true;
      }
      throw mapOperationError('read', ffiError);
    }
    return readFramedEntries(readOwnedBytes(outPtr[0], outLen[0]));
  }

  async sync(): Promise<bigint> {
    this.ensureReady();
    const head = await this.head();
    if (head.synced === head.position) return head.position;
    try {
      await this.options.fault?.('beforeSyncCommit');
      const outPos: [bigint] = [0n];
      const outErrPtr: [unknown] = [null];
      const outErrLen: [number] = [0];
      const status = native().sync(this.handle, outPos, outErrPtr, outErrLen);
      this.syncIoCounters();
      if (status !== 0) {
        this.poisoned = true;
        throw mapOperationError('sync', decodeFfiError(outErrPtr[0], outErrLen[0]), {epoch: head.epoch, position: head.position});
      }
      await this.observeSharedDirectory();
      await this.options.fault?.('afterSyncCommit');
      return outPos[0];
    } catch (cause) {
      if (cause instanceof DataRuntimeError) throw cause;
      this.poisoned = true;
      throw new DataRuntimeError('data_log_sync_unknown', {epoch: head.epoch, position: head.position, cause});
    }
  }

  async compact(through: bigint): Promise<void> {
    this.ensureReady();
    const head = await this.head();
    if (through < head.compacted || through > head.position) {
      throw new DataRuntimeError('data_invalid_fence', {epoch: head.epoch, position: through});
    }
    if (through === head.compacted) return;
    try {
      await this.options.fault?.('beforeCompactCommit');
      const outErrPtr: [unknown] = [null];
      const outErrLen: [number] = [0];
      const status = native().compact(this.handle, through, 1, outErrPtr, outErrLen);
      this.syncIoCounters();
      if (status !== 0) {
        this.poisoned = true;
        throw mapOperationError('compact', decodeFfiError(outErrPtr[0], outErrLen[0]), {epoch: head.epoch, position: through});
      }
      await this.observeSharedDirectory();
      await this.options.fault?.('afterCompactCommit');
    } catch (cause) {
      if (cause instanceof DataRuntimeError) throw cause;
      this.poisoned = true;
      throw new DataRuntimeError('data_reclaim_unknown', {epoch: head.epoch, position: through, cause});
    }
  }

  async maintenanceDue(): Promise<boolean> {
    return (await this.maintenanceHint()).due;
  }

  async maintenanceHint(): Promise<{readonly due: boolean; readonly extent: number; readonly stepBytes: number}> {
    this.ensureReady();
    const outPtr: [unknown] = [null];
    const outLen: [number] = [0];
    const outErrPtr: [unknown] = [null];
    const outErrLen: [number] = [0];
    const status = native().maintenanceHint(this.handle, outPtr, outLen, outErrPtr, outErrLen);
    if (status !== 0) {
      throw mapOperationError('maintenance', decodeFfiError(outErrPtr[0], outErrLen[0]));
    }
    const raw = JSON.parse(readOwnedBytes(outPtr[0], outLen[0]).toString('utf8')) as {
      due: boolean; extent: string; stepBytes: string;
    };
    return {due: raw.due, extent: Number(raw.extent), stepBytes: Number(raw.stepBytes)};
  }

  async purge(): Promise<Maintenance> {
    this.ensureReady();
    const outPtr: [unknown] = [null];
    const outLen: [number] = [0];
    const outErrPtr: [unknown] = [null];
    const outErrLen: [number] = [0];
    const status = native().purge(this.handle, outPtr, outLen, outErrPtr, outErrLen);
    this.syncIoCounters();
    if (status !== 0) {
      this.poisoned = true;
      throw mapOperationError('purge', decodeFfiError(outErrPtr[0], outErrLen[0]));
    }
    await this.observeSharedDirectory();
    const raw = JSON.parse(readOwnedBytes(outPtr[0], outLen[0]).toString('utf8')) as {
      compactionSuggested: boolean; bytesOnDisk: string; logicalBytes: string; files: number;
    };
    return {
      compactionSuggested: raw.compactionSuggested,
      bytesOnDisk: Number(raw.bytesOnDisk),
      logicalBytes: Number(raw.logicalBytes),
      files: raw.files,
    };
  }

  /** Copy all files in the locked Raft log directory into a private backup directory. */
  async backup(destination: string): Promise<void> {
    this.ensureReady();
    const bytes = Buffer.from(destination, 'utf8');
    const outErrPtr: [unknown] = [null];
    const outErrLen: [number] = [0];
    let reservation: SharedReservation | undefined;
    try {
      const usage = await this.extentUsage();
      reservation = await this.options.sharedQuota?.reserve(usage.managedFileExtentBytes, 'maintenance');
      const status = native().backup(this.handle, bytes, bytes.length, outErrPtr, outErrLen);
      if (status !== 0) {
        throw mapOperationError('backup', decodeFfiError(outErrPtr[0], outErrLen[0]));
      }
      await this.observeSharedDirectory(destination);
    } finally {
      await reservation?.close();
    }
  }

  async managedBytes(): Promise<number> {
    return Number((await this.extentUsage()).managedFileExtentBytes);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const handle = this.handle;
    this.handle = null;
    handleRegistry.unregister(this);
    if (handle === null || handle === undefined) return;
    try {
      const outErrPtr: [unknown] = [null];
      const outErrLen: [number] = [0];
      const status = native().close(handle, outErrPtr, outErrLen);
      // Sample final I/O counters before freeing the native handle.
      this.syncIoCountersForHandle(handle);
      if (status !== 0) {
        throw mapOperationError('maintenance', decodeFfiError(outErrPtr[0], outErrLen[0]));
      }
    } finally {
      native().drop(handle);
    }
  }

  private ensureReady(): void {
    if (this.closed) throw new DataRuntimeError('data_owner_closed');
    if (this.poisoned) throw new DataRuntimeError('data_recovery_required');
  }

  private syncIoCounters(): void {
    if (this.options.ioCounters === undefined || this.handle === null || this.handle === undefined) return;
    this.syncIoCountersForHandle(this.handle);
  }

  private syncIoCountersForHandle(handle: unknown): void {
    if (this.options.ioCounters === undefined) return;
    const outPtr: [unknown] = [null];
    const outLen: [number] = [0];
    const outErrPtr: [unknown] = [null];
    const outErrLen: [number] = [0];
    const status = native().ioSnapshot(handle, outPtr, outLen, outErrPtr, outErrLen);
    if (status !== 0) {
      readOwnedBytes(outErrPtr[0], outErrLen[0]);
      return;
    }
    const raw = JSON.parse(readOwnedBytes(outPtr[0], outLen[0]).toString('utf8')) as {
      writeCalls: string; writeBytes: string; writeErrors: string; syncCalls: string; syncErrors: string;
    };
    this.options.ioCounters.syncFrom({
      writeCalls: BigInt(raw.writeCalls),
      writeBytes: BigInt(raw.writeBytes),
      writeErrors: BigInt(raw.writeErrors),
      syncCalls: BigInt(raw.syncCalls),
      syncErrors: BigInt(raw.syncErrors),
    });
  }

  private async observeSharedDirectory(directory = this.directory): Promise<void> {
    if (this.options.sharedQuota === undefined) return;
    try {
      const entries = await readdir(directory);
      for (const name of entries) {
        const full = path.resolve(directory, name);
        try {
          const info = await stat(full);
          if (info.isFile()) await this.options.sharedQuota.observe(full, BigInt(info.size));
        } catch {
          await this.options.sharedQuota.remove(full);
        }
      }
    } catch {}
  }
}
