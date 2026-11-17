import {commandFingerprint, decodeRecord, encodeRecord} from './codec.mts';
import {DataRuntimeError, DEFAULT_COORDINATOR_CONFIG, validIdentity} from './contracts.mts';
import type {Accepted, CoordinatorConfig, DurableLog, OperationReceipt, Projector,
  ReadFence, ReclaimFence, WriteOptions, WriteReceipt} from './contracts.mts';

/** One asynchronous admission owner joins the durable suffix to its SQL prefix. */
export class Coordinator<Command, Result> {
  private readonly log: DurableLog;
  private readonly projector: Projector<Command, Result>;
  private readonly config: CoordinatorConfig;
  private epoch = '';
  private accepted = 0n;
  private materialized = 0n;
  private pending: Accepted<Command, Result>[] = [];
  private pendingSizes: number[] = [];
  private pendingBytes = 0;
  private blocked = false;
  private closed = false;
  private queue: Promise<void> = Promise.resolve();
  private lastReclaimAttempt = 0n;

  private constructor(log: DurableLog, projector: Projector<Command, Result>, config: CoordinatorConfig) {
    this.log = log;
    this.projector = projector;
    this.config = config;
  }

  static async open<Command, Result>(log: DurableLog, projector: Projector<Command, Result>,
    configuration: Partial<CoordinatorConfig> = {}): Promise<Coordinator<Command, Result>> {
    const owner = new Coordinator(log, projector, {...DEFAULT_COORDINATOR_CONFIG, ...configuration});
    try {
      owner.validateConfig();
      const head = await log.head();
      const sql = await projector.state();
      owner.epoch = head.epoch;
      if (!validIdentity(sql.epoch) || sql.epoch !== head.epoch) throw new DataRuntimeError('data_epoch_mismatch');
      if (sql.position > head.position || sql.position < head.compacted) throw new DataRuntimeError('data_invalid_pairing');
      owner.accepted = head.position;
      owner.materialized = sql.position;
      // Opening freezes the accepted head, then replays bounded pages.
      while (owner.materialized < owner.accepted) {
        const records = await log.readRange(owner.materialized + 1n,
          Math.min(owner.config.replayBatchRecords, owner.config.maxPendingRecords), owner.config.maxPendingBytes);
        if (records.length === 0) throw new DataRuntimeError('data_corrupt_log', {phase: 'missing_suffix'});
        for (const entry of records) {
          const expected = owner.materialized + BigInt(owner.pending.length) + 1n;
          if (entry.position !== expected || entry.position > owner.accepted) throw new DataRuntimeError('data_corrupt_log');
          const record = decodeRecord(entry.payload, entry.position, owner.epoch, owner.config.maxCommandBytes, projector);
          if (owner.pending.some(old => old.operationId === record.operationId) || await projector.lookup(record.operationId)) {
            throw new DataRuntimeError('data_corrupt_record', {position: entry.position, phase: 'duplicate_operation'});
          }
          owner.pending.push(record);
          owner.pendingSizes.push(entry.payload.length);
          owner.pendingBytes += entry.payload.length;
        }
        const through = owner.pending.at(-1)?.position;
        if (through === undefined) throw new DataRuntimeError('data_corrupt_log');
        await owner.materialize(through);
      }
      return owner;
    } catch (cause) {
      await log.close();
      throw cause;
    }
  }

  write(command: Command, options: WriteOptions = {}): Promise<WriteReceipt<Result>> {
    let encoded: ReturnType<typeof commandFingerprint>;
    try {
      encoded = commandFingerprint(command);
    } catch (cause) {
      return Promise.reject(cause);
    }
    const frozenOptions = {...options};
    return this.exclusive(async () => {
      this.ensureReady();
      // Capture before queueing so mutation of a caller-owned DTO cannot change
      // a waiting operation's identity, payload or selected durability.
      const frozenCommand = this.projector.decodeCommand(JSON.parse(encoded.bytes.toString('utf8')) as unknown);
      const operationId = this.projector.operationId(frozenCommand);
      const position = this.accepted + 1n;
      if (!validIdentity(operationId)) throw new DataRuntimeError('data_invalid_operation_id', {position});
      if (encoded.bytes.length > this.config.maxCommandBytes || position > 0x7fff_ffff_ffff_ffffn) {
        throw new DataRuntimeError('data_pending_limit', {operationId, position});
      }
      const pending = this.pending.find(record => record.operationId === operationId);
      if (pending) return this.existing(pending, encoded.fingerprint, frozenOptions);
      await this.checkSqlState();
      let saved: OperationReceipt<Result> | undefined;
      try {
        saved = await this.projector.lookup(operationId);
      } catch (cause) {
        this.blocked = true;
        throw new DataRuntimeError('data_projection_failed', {phase: 'lookup', operationId, position, cause});
      }
      if (saved) {
        if (saved.operationId !== operationId || saved.position < 1n || saved.position > this.materialized) {
          this.blocked = true;
          throw new DataRuntimeError('data_corrupt_receipt', {operationId, position: saved.position});
        }
        return this.existing(saved, encoded.fingerprint, frozenOptions);
      }
      const admission = await this.projector.validate(frozenCommand, this.pending);
      const frozenResult = this.projector.decodeResult(JSON.parse(commandFingerprint(admission.result).bytes.toString('utf8')) as unknown);
      if (admission.kind === 'legacy') {
        await this.completeAccepted(operationId, this.materialized, frozenOptions, true);
        return {epoch: this.epoch, position: this.materialized, operationId, result: frozenResult,
          materialized: true, replayed: true, legacy: true};
      }
      const prepared: Accepted<Command, Result> = {epoch: this.epoch, position, operationId,
        fingerprint: encoded.fingerprint, command: frozenCommand, result: frozenResult};
      const payload = encodeRecord(prepared);
      const record = decodeRecord(payload, position, this.epoch, this.config.maxCommandBytes, this.projector);
      if (payload.length > this.config.maxPendingBytes) throw new DataRuntimeError('data_pending_limit', {operationId, position});
      if (this.pending.length >= this.config.maxPendingRecords || this.pendingBytes + payload.length > this.config.maxPendingBytes) {
        await this.materialize(this.accepted);
      }
      await this.append(record, payload, frozenOptions.durability === 'device');
      this.accepted = position;
      this.pending.push(record);
      this.pendingSizes.push(payload.length);
      this.pendingBytes += payload.length;
      try {
        if (frozenOptions.mode === 'immediate' || this.pending.length >= this.config.materializeRecords
          || this.pendingBytes >= this.config.materializeBytes) await this.materialize(position);
        await this.reclaim(false);
      } catch (cause) {
        this.blocked = true;
        throw new DataRuntimeError('data_accepted_incomplete', {epoch: this.epoch, position, operationId, cause});
      }
      return {epoch: this.epoch, position, operationId, result: this.copyResult(record.result),
        materialized: position <= this.materialized, replayed: false, legacy: false};
    });
  }

  read<Value>(query: (fence: ReadFence) => Promise<Value>): Promise<{fence: ReadFence; value: Value}> {
    return this.exclusive(async () => {
      this.ensureReady();
      const fence = this.fence();
      await this.materialize(fence.position);
      // Admission remains held through the complete application SQL guard.
      return {fence, value: await query(fence)};
    });
  }

  barrier(fence?: ReadFence): Promise<ReadFence> {
    return this.exclusive(async () => {
      this.ensureReady();
      const target = fence ?? this.fence();
      this.checkFence(target);
      await this.materialize(target.position);
      return {...target};
    });
  }

  sync(): Promise<bigint> {
    return this.exclusive(async () => {
      this.ensureReady();
      try {
        return await this.log.sync();
      } catch (cause) {
        this.blocked = true;
        throw cause;
      }
    });
  }

  maintain(): Promise<boolean> {
    return this.exclusive(async () => {this.ensureReady(); return this.reclaim(true);});
  }

  inspect(): Promise<{accepted: ReadFence; materialized: bigint; pendingRecords: number; pendingBytes: number; blocked: boolean}> {
    return this.exclusive(async () => ({accepted: this.fence(), materialized: this.materialized,
      pendingRecords: this.pending.length, pendingBytes: this.pendingBytes, blocked: this.blocked}));
  }

  close(drain = true): Promise<void> {
    return this.exclusive(async () => {
      if (this.closed) return;
      try {
        if (drain) {
          this.ensureReady();
          await this.materialize(this.accepted);
          await this.log.sync();
        }
      } finally {
        this.closed = true;
        await this.log.close();
      }
    });
  }

  private async existing(receipt: OperationReceipt<Result>, fingerprint: string,
    options: WriteOptions): Promise<WriteReceipt<Result>> {
    if (receipt.fingerprint !== fingerprint) {
      throw new DataRuntimeError('data_operation_conflict', {operationId: receipt.operationId, position: receipt.position});
    }
    await this.completeAccepted(receipt.operationId, receipt.position, options, false);
    return {epoch: this.epoch, position: receipt.position, operationId: receipt.operationId,
      result: this.copyResult(receipt.result), materialized: receipt.position <= this.materialized, replayed: true, legacy: false};
  }

  private async completeAccepted(operationId: string, position: bigint, options: WriteOptions, legacy: boolean): Promise<void> {
    try {
      if (options.durability === 'device') await this.log.sync();
      if (options.mode === 'immediate') await this.materialize(legacy ? this.accepted : position);
    } catch (cause) {
      this.blocked = true;
      throw new DataRuntimeError('data_accepted_incomplete', {epoch: this.epoch, position, operationId, cause});
    }
  }

  private async append(record: Accepted<Command, Result>, payload: Buffer, device: boolean): Promise<void> {
    try {
      await this.log.append(record.position, payload, device);
    } catch (cause) {
      if (cause instanceof DataRuntimeError && cause.code === 'data_capacity_not_accepted') {
        let reclaimed: boolean;
        try {
          reclaimed = await this.reclaim(true);
        } catch (maintenanceCause) {
          // The new command never entered a native write, even if draining an
          // older accepted prefix failed and blocked the owner.
          throw new DataRuntimeError('data_write_not_accepted', {epoch: this.epoch,
            position: record.position, operationId: record.operationId, cause: maintenanceCause});
        }
        if (reclaimed) {
          try {
            await this.log.append(record.position, payload, device);
            return;
          } catch (retryCause) {
            cause = retryCause;
          }
        }
      }
      const rejected = cause instanceof DataRuntimeError && cause.code === 'data_capacity_not_accepted';
      if (!rejected) this.blocked = true;
      throw new DataRuntimeError(rejected ? 'data_write_not_accepted' : 'data_commit_unknown', {
        epoch: this.epoch, position: record.position, operationId: record.operationId, cause,
      });
    }
  }

  private async materialize(target: bigint): Promise<void> {
    await this.checkSqlState();
    while (this.materialized < target) {
      const records = this.pending.filter(record => record.position <= target).slice(0, this.config.replayBatchRecords);
      const through = records.at(-1)?.position;
      if (through === undefined) {
        this.blocked = true;
        throw new DataRuntimeError('data_corrupt_record', {phase: 'missing_pending_record'});
      }
      try {
        await this.projector.applyBatch(records);
        const sql = await this.projector.state();
        if (sql.epoch !== this.epoch || sql.position !== through) throw new DataRuntimeError('data_non_atomic_watermark');
      } catch (cause) {
        this.blocked = true;
        throw new DataRuntimeError('data_projection_failed', {epoch: this.epoch, position: through, phase: 'apply_batch', cause});
      }
      this.materialized = through;
      this.pending.splice(0, records.length);
      this.pendingBytes -= this.pendingSizes.splice(0, records.length).reduce((sum, bytes) => sum + bytes, 0);
    }
  }

  private async checkSqlState(): Promise<void> {
    try {
      const state = await this.projector.state();
      if (state.epoch !== this.epoch || state.position !== this.materialized) throw new DataRuntimeError('data_external_watermark_change');
    } catch (cause) {
      this.blocked = true;
      throw new DataRuntimeError('data_projection_failed', {epoch: this.epoch, position: this.materialized, phase: 'state', cause});
    }
  }

  private async reclaim(force: boolean): Promise<boolean> {
    if (!force && (!await this.log.maintenanceDue() || this.accepted - this.lastReclaimAttempt < 256n)) return false;
    await this.materialize(this.accepted);
    this.lastReclaimAttempt = this.accepted;
    try {
      const proof = await this.projector.reclaimFence(this.fence());
      if (proof === undefined) return false;
      this.validateReclaim(proof);
      const head = await this.log.head();
      if (proof.position <= head.compacted) return false;
      await this.log.compact(proof.position);
      return true;
    } catch (cause) {
      this.blocked = true;
      throw new DataRuntimeError('data_recovery_required', {phase: 'reclaim', epoch: this.epoch, cause});
    }
  }

  private validateReclaim(proof: ReclaimFence): void {
    this.checkFence(proof);
    if (proof.position > this.materialized || proof.position > proof.sqlDurablePosition
      || proof.position > proof.retentionSafePosition) throw new DataRuntimeError('data_invalid_fence');
  }

  private validateConfig(): void {
    const config = this.config;
    if (!Object.values(config).every(value => Number.isSafeInteger(value) && value > 0)
      || config.replayBatchRecords > 4096 || config.maxPendingRecords < config.materializeRecords
      || config.maxPendingBytes < config.materializeBytes || config.maxPendingBytes < config.maxCommandBytes) {
      throw new DataRuntimeError('data_invalid_configuration');
    }
  }

  private checkFence(fence: ReadFence): void {
    if (fence.epoch !== this.epoch) throw new DataRuntimeError('data_epoch_mismatch');
    if (fence.position < 0n || fence.position > this.accepted) throw new DataRuntimeError('data_invalid_fence');
  }

  private ensureReady(): void {
    if (this.blocked) throw new DataRuntimeError('data_recovery_required', {epoch: this.epoch});
    if (this.closed) throw new DataRuntimeError('data_owner_closed', {epoch: this.epoch});
  }

  private fence(): ReadFence {return {epoch: this.epoch, position: this.accepted};}
  private copyResult(result: Result): Result {
    return this.projector.decodeResult(JSON.parse(commandFingerprint(result).bytes.toString('utf8')) as unknown);
  }

  private exclusive<Value>(operation: () => Promise<Value>): Promise<Value> {
    const pending = this.queue.then(operation);
    this.queue = pending.then(() => undefined, () => undefined);
    return pending;
  }
}
