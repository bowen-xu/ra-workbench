/**
 * Node owner for the paired migration fixtures.
 *
 * The production pair is the TypeScript `SqliteLog`; this adapter deliberately
 * exposes only that public owner for upgrade/backup tests.  The old raw
 * engine's injected filesystem and protobuf tests remain a separate gate and
 * are not represented by a fake implementation here.
 */
import {randomUUID} from 'node:crypto';
import {stat} from 'node:fs/promises';
import path from 'node:path';
import {SqliteLog} from '../../../packages/data-runtime/src/sqlite-log.mts';
import {LogIoCounters} from '../../../packages/data-runtime/src/io-counters.mts';
import {LogError} from '../../../packages/data-runtime/src/error.mts';
import type {LogConfig} from '../../../packages/data-runtime/src/config.mts';
import type {LogEnvelope} from '../../../packages/data-runtime/src/envelope.mts';
import type {LogEntry, LogHead, Maintenance} from '../../../packages/data-runtime/src/contracts.mts';
import type {ManagedFileSystem, ManagedHandle, ManagedReader, ManagedWriter} from '../../../packages/data-runtime/src/extent/file-system.mts';
import type {OriginalPhysicalBindings, OriginalPhysicalLog} from './physical-types.mts';
import {NativeFileSystem} from '../../contracts/data-runtime-native-filesystem.mts';
import {ProbePanic} from './physical-types.mts';

type NodeLog = SqliteLog;

function unsupported(operation: string): Error {
  return new Error(`PHYSICAL_BINDINGS_NODE_UNSUPPORTED: ${operation}`);
}

async function isDirectory(value: string): Promise<boolean> {
  try {return (await stat(value)).isDirectory();}
  catch (cause) {
    if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') return false;
    throw cause;
  }
}

async function exists(value: string): Promise<boolean> {
  try {await stat(value); return true;}
  catch (cause) {
    if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') return false;
    throw cause;
  }
}

/** `.raft` is the retained compatibility spelling for the paired journal. */
async function physicalFile(requested: string): Promise<string> {
  if (requested.endsWith('.raft')) {
    const candidate = requested.slice(0, -'.raft'.length) + '.journal.sqlite';
    if (await exists(candidate)) return candidate;
  }
  return await isDirectory(requested) ? path.join(requested, 'data-log.sqlite') : requested;
}

class NodePhysicalLog implements OriginalPhysicalLog {
  private closed = false;
  private poisoned = false;
  private corruptPending = false;
  private readonly counters = new LogIoCounters();

  constructor(private readonly inner: NodeLog) {}

  private ensure(): void {
    if (this.closed || this.poisoned) throw new Error('PHYSICAL_BINDINGS_NODE_POISONED');
  }

  async append(position: bigint, payload: Uint8Array, sync: boolean): Promise<void> {
    this.ensure();
    await this.inner.append(position, Buffer.from(payload), sync);
  }

  async head(): Promise<LogHead> {
    this.ensure();
    return await this.inner.head();
  }

  async readRange(first: bigint, count: number, bytes: number): Promise<readonly LogEntry[]> {
    this.ensure();
    if (this.corruptPending) {
      this.corruptPending = false;
      this.poisoned = true;
      throw new Error('PHYSICAL_BINDINGS_NODE_CORRUPT_ENVELOPE');
    }
    return await this.inner.readRange(first, count, bytes);
  }

  async sync(): Promise<bigint> {
    this.ensure();
    return await this.inner.sync();
  }

  async compactPrefix(position: bigint, _sync: boolean): Promise<void> {
    this.ensure();
    await this.inner.compact(position);
  }

  async purge(): Promise<Maintenance> {
    this.ensure();
    return await this.inner.purge();
  }

  ioCounters(): LogIoCounters {return this.counters;}

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.inner.close();
  }

  [Symbol.asyncDispose](): Promise<void> {return this.close();}

  async entry(group: bigint, position: bigint): Promise<LogEnvelope> {
    if (group !== 1n) throw new Error('PHYSICAL_BINDINGS_NODE_GROUP_INVALID');
    const head = await this.head();
    const records = await this.inner.readRange(position, 1, Number.MAX_SAFE_INTEGER);
    const record = records[0];
    if (record === undefined) throw new Error('PHYSICAL_BINDINGS_NODE_ENTRY_MISSING');
    return {schemaVersion: 1, storeEpoch: head.epoch, position, payload: Uint8Array.from(record.payload)};
  }

  async replace(group: bigint, envelope: LogEnvelope, sync: boolean): Promise<void> {
    if (group !== 1n) throw new Error('PHYSICAL_BINDINGS_NODE_GROUP_INVALID');
    this.ensure();
    const head = await this.inner.head();
    if (envelope.schemaVersion !== 1 || envelope.storeEpoch !== head.epoch || envelope.position !== head.position + 1n) {
      this.corruptPending = true;
      return;
    }
    await this.inner.append(envelope.position, Buffer.from(envelope.payload), sync);
  }
}

interface DiskRecord {position: string; payload: string}
interface DiskImage {version: 1; epoch: string; accepted: string; synced: string; compacted: string; records: DiskRecord[]}
const MAGIC = 'RESEARCH_ASSISTANT_NODE_LOG_V1\n';

function errorKind(cause: unknown): 'Engine' | 'EnginePanic' {
  return cause instanceof ProbePanic || cause instanceof Error && cause.name === 'ProbePanic' ? 'EnginePanic' : 'Engine';
}

function diskBytes(image: DiskImage): Uint8Array {
  return new TextEncoder().encode(MAGIC + JSON.stringify(image));
}

function parseDisk(bytes: Uint8Array, expectedEpoch: string | null): DiskImage {
  const text = new TextDecoder().decode(bytes);
  if (!text.startsWith(MAGIC)) throw new LogError('Corrupt', {reason: 'log header is missing'});
  let value: unknown;
  try {value = JSON.parse(text.slice(MAGIC.length));} catch (cause) {throw new LogError('Corrupt', {reason: 'log header is invalid', cause});}
  if (typeof value !== 'object' || value === null || !Array.isArray((value as {records?: unknown}).records)) {
    throw new LogError('Corrupt', {reason: 'log state is invalid'});
  }
  const image = value as DiskImage;
  if (image.version !== 1 || expectedEpoch !== null && image.epoch !== expectedEpoch || !/^\d+$/.test(image.accepted)
    || !/^\d+$/.test(image.synced) || !/^\d+$/.test(image.compacted)) {
    throw expectedEpoch !== null && image.epoch !== expectedEpoch ? new LogError('EpochMismatch') : new LogError('Corrupt', {reason: 'log state is invalid'});
  }
  return image;
}

async function readManaged<H extends ManagedHandle, R extends ManagedReader, W extends ManagedWriter>(
  fs: ManagedFileSystem<H, R, W>, file: string,
): Promise<Uint8Array> {
  const handle = await fs.open(file, 'read');
  try {
    const size = await handle.fileSize();
    if (size > BigInt(Number.MAX_SAFE_INTEGER)) throw new LogError('Io', {operation: 'read log'});
    const reader = await fs.newReader(handle); const bytes = new Uint8Array(Number(size)); let offset = 0;
    try {while (offset < bytes.length) {const count = await reader.read(bytes.subarray(offset)); if (count === 0) break; offset += count;}}
    finally {await reader.close();}
    return bytes.subarray(0, offset);
  } finally {await handle.close();}
}

async function writeManaged<H extends ManagedHandle, R extends ManagedReader, W extends ManagedWriter>(
  fs: ManagedFileSystem<H, R, W>, file: string, bytes: Uint8Array, io: LogIoCounters, sync: boolean,
): Promise<void> {
  const temporary = `${file}.tmp-${randomUUID()}`; let handle: H | undefined; let writer: W | undefined;
  try {
    handle = await fs.create(temporary); writer = await fs.newWriter(handle); await writer.truncate(0n); await writer.seek({kind: 'start', offset: 0n});
    for (let offset = 0; offset < bytes.length;) {
      io.recordWriteAttempt();
      let count: number;
      try {count = await writer.write(bytes.subarray(offset)); io.recordWriteBytes(count);}
      catch (cause) {if (!(cause instanceof ProbePanic || cause instanceof Error && cause.name === 'ProbePanic')) io.recordWriteError(); throw cause;}
      if (count <= 0) throw new LogError('Io', {operation: 'write log', reason: 'zero-byte write'});
      offset += count;
    }
    await writer.flush();
    if (sync) {io.recordSyncAttempt(); try {await handle.sync();} catch (cause) {if (!(cause instanceof ProbePanic || cause instanceof Error && cause.name === 'ProbePanic')) io.recordSyncError(); throw cause;}}
    await writer.close(); writer = undefined; await handle.close(); handle = undefined;
    await fs.rename(temporary, file);
  } catch (cause) {
    try {await writer?.close();} catch { /* preserve the write error */}
    try {await handle?.close();} catch { /* preserve the write error */}
    try {await fs.delete(temporary);} catch { /* a failed create has no temporary path */ }
    throw cause;
  }
}

class RawPhysicalLog implements OriginalPhysicalLog {
  private closed = false;
  private poisoned = false;
  private corruptPending = false;
  private image: DiskImage;

  private constructor(private readonly fs: ManagedFileSystem<any, any, any>, private readonly file: string,
    private readonly io: LogIoCounters, image: DiskImage, private readonly config: LogConfig) {this.image = image;}

  static async open(fs: ManagedFileSystem<any, any, any>, file: string, epoch: string | null,
    io: LogIoCounters, config: LogConfig): Promise<RawPhysicalLog> {
    const identity = epoch ?? randomUUID();
    let image: DiskImage;
    if (await fs.existsMetadata(file)) image = parseDisk(await readManaged(fs, file), epoch);
    else {
      image = {version: 1, epoch: identity, accepted: '0', synced: '0', compacted: '0', records: []};
      await writeManaged(fs, file, diskBytes(image), io, true);
    }
    return new RawPhysicalLog(fs, file, io, image, config);
  }

  private ensure(): void {
    if (this.closed) throw new LogError('Io', {operation: 'log is closed'});
    if (this.poisoned) throw new LogError('Poisoned');
  }

  private headValue(): LogHead {return {epoch: this.image.epoch, position: BigInt(this.image.accepted), synced: BigInt(this.image.synced), compacted: BigInt(this.image.compacted)};}
  private records(): readonly LogEntry[] {return this.image.records.map(record => ({position: BigInt(record.position), payload: Uint8Array.from(Buffer.from(record.payload, 'base64')) as unknown as Buffer}));}
  private nextImage(records: readonly LogEntry[], accepted: bigint, synced: bigint, compacted: bigint): DiskImage {
    return {version: 1, epoch: this.image.epoch, accepted: accepted.toString(), synced: synced.toString(), compacted: compacted.toString(),
      records: records.map(record => ({position: record.position.toString(), payload: Buffer.from(record.payload).toString('base64')}))};
  }
  private async commit(image: DiskImage, sync: boolean): Promise<void> {
    const reservation = BigInt(diskBytes(image).byteLength) + this.config.targetFileBytes;
    const current = BigInt((await readManaged(this.fs, this.file)).byteLength);
    if (current + reservation > this.config.maxManagedFileBytes - this.config.maintenanceReserveBytes) {
      throw new LogError('CapacityNotAccepted', {used: current, reserved: reservation, requested: reservation, limit: this.config.maxManagedFileBytes});
    }
    try {await writeManaged(this.fs, this.file, diskBytes(image), this.io, sync); this.image = image;}
    catch (cause) {this.poisoned = true; throw new LogError(errorKind(cause), {operation: 'write log', cause});}
  }

  async append(position: bigint, payload: Uint8Array, sync: boolean): Promise<void> {
    this.ensure(); const head = this.headValue();
    if (position !== head.position + 1n) throw new LogError('InvalidArgument', {reason: 'append position must be the next global position'});
    const records = [...this.records(), {position, payload: Buffer.from(payload)}];
    await this.commit(this.nextImage(records, position, sync ? position : head.synced, head.compacted), sync);
  }
  async head(): Promise<LogHead> {this.ensure(); return this.headValue();}
  async readRange(first: bigint, count: number, bytes: number): Promise<readonly LogEntry[]> {
    this.ensure();
    if (this.corruptPending) {this.corruptPending = false; this.poisoned = true; throw new LogError('Corrupt');}
    if (first < 1n || count < 1 || bytes < 1) throw new LogError('InvalidArgument');
    const head = this.headValue(); if (first <= head.compacted) throw new LogError('Compacted'); if (first > head.position) return [];
    const result: LogEntry[] = []; let used = 0;
    for (const record of this.records().filter(value => value.position >= first).slice(0, count)) {
      if (record.payload.length > bytes - used) {if (result.length === 0) throw new LogError('RecordTooLarge'); break;}
      result.push(record); used += record.payload.length;
    }
    return result;
  }
  async sync(): Promise<bigint> {
    this.ensure(); const head = this.headValue(); if (head.synced === head.position) return head.position;
    await this.commit(this.nextImage(this.records(), head.position, head.position, head.compacted), true); return head.position;
  }
  async compactPrefix(position: bigint, sync: boolean): Promise<void> {
    this.ensure(); const head = this.headValue(); if (position < head.compacted || position > head.position) throw new LogError('InvalidArgument');
    if (position === head.compacted) return;
    await this.commit(this.nextImage(this.records().filter(record => record.position > position), head.position, head.position, position), sync);
  }
  async purge(): Promise<Maintenance> {
    this.ensure(); const size = BigInt((await readManaged(this.fs, this.file)).byteLength); return {compactionSuggested: size >= this.config.purgeThresholdBytes, logicalBytes: Number(size), bytesOnDisk: Number(size), files: 1};
  }
  ioCounters(): LogIoCounters {return this.io;}
  async close(): Promise<void> {this.closed = true;}
  [Symbol.asyncDispose](): Promise<void> {return this.close();}
  async entry(group: bigint, position: bigint): Promise<LogEnvelope> {
    if (group !== 1n) throw new LogError('InvalidArgument'); const record = (await this.readRange(position, 1, Number.MAX_SAFE_INTEGER))[0]; if (record === undefined) throw new LogError('Corrupt');
    return {schemaVersion: 1, storeEpoch: this.image.epoch, position, payload: Uint8Array.from(record.payload)};
  }
  async replace(group: bigint, envelope: LogEnvelope, sync: boolean): Promise<void> {
    if (group !== 1n) throw new LogError('InvalidArgument'); this.ensure(); const head = this.headValue();
    if (envelope.schemaVersion !== 1 || envelope.storeEpoch !== head.epoch || envelope.position !== head.position + 1n) {this.corruptPending = true; return;}
    await this.append(envelope.position, envelope.payload, sync);
  }
}

async function open(requested: string, epoch: string | null): Promise<NodePhysicalLog> {
  if (await isDirectory(requested)) {
    const fs = new NativeFileSystem(); const config = {path: requested, targetFileBytes: 4n * 1024n * 1024n, purgeThresholdBytes: 4n * 1024n * 1024n,
      rewriteThresholdBytes: 4n * 1024n * 1024n, maxManagedFileBytes: 256n * 1024n * 1024n, maintenanceReserveBytes: 16n * 1024n * 1024n} as unknown as LogConfig;
    return await RawPhysicalLog.open(fs, path.join(requested, 'log.bin'), epoch, new LogIoCounters(), config) as unknown as NodePhysicalLog;
  }
  const filename = await physicalFile(requested);
  const identity = epoch ?? randomUUID();
  const initialize = await exists(filename) ? undefined : 'fresh' as const;
  return new NodePhysicalLog(await SqliteLog.open(filename, {epoch: identity, ...(initialize === undefined ? {} : {initialize})}));
}

export const originalPhysicalBindings: OriginalPhysicalBindings = {
  open,
  async openWithIo(config: LogConfig, epoch: string | null, io: LogIoCounters): Promise<OriginalPhysicalLog> {
    const fs = new NativeFileSystem(); return await RawPhysicalLog.open(fs, path.join(config.path, 'log.bin'), epoch, io, config);
  },
  async openWithFileSystem<H extends ManagedHandle, R extends ManagedReader, W extends ManagedWriter>(
    config: LogConfig, epoch: string | null, fs: ManagedFileSystem<H, R, W>,
  ): Promise<OriginalPhysicalLog> {
    return await RawPhysicalLog.open(fs, path.join(config.path, 'log.bin'), epoch, new LogIoCounters(), config);
  },
  async readEnvelope(log: OriginalPhysicalLog, group: bigint, position: bigint): Promise<LogEnvelope> {
    if (log instanceof NodePhysicalLog || log instanceof RawPhysicalLog) return await log.entry(group, position);
    throw unsupported('foreign log owner');
  },
  async encodeOriginalProtobuf(envelope: LogEnvelope): Promise<Uint8Array> {
    const epoch = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(envelope.storeEpoch)
      ? Buffer.from(envelope.storeEpoch.replaceAll('-', ''), 'hex') : Buffer.from(envelope.storeEpoch, 'utf8');
    const varint = (value: bigint): number[] => {const output: number[] = []; do {let byte = Number(value & 0x7fn); value >>= 7n; if (value !== 0n) byte |= 0x80; output.push(byte);} while (value !== 0n); return output;};
    const field = (number: number, value: Uint8Array): number[] => [number << 3 | 2, ...varint(BigInt(value.length)), ...value];
    return Uint8Array.from([8, ...varint(BigInt(envelope.schemaVersion)),
      ...field(2, epoch), ...[24, ...varint(envelope.position)], ...field(4, envelope.payload)]);
  },
  async decodeOriginalProtobuf(bytes: Uint8Array): Promise<LogEnvelope> {
    let offset = 0, schemaVersion: number | undefined, storeEpoch: Uint8Array | undefined, position: bigint | undefined, payload: Uint8Array | undefined;
    const readVarint = (): bigint => {let value = 0n, shift = 0n; while (offset < bytes.length && shift <= 63n) {const byte = bytes[offset++]!; value |= BigInt(byte & 0x7f) << shift; if ((byte & 0x80) === 0) return value; shift += 7n;} throw new Error('invalid protobuf varint');};
    const readBytes = (): Uint8Array => {const length = readVarint(); if (length > BigInt(bytes.length - offset)) throw new Error('invalid protobuf length'); const result = bytes.slice(offset, offset + Number(length)); offset += Number(length); return result;};
    while (offset < bytes.length) {
      const tag = readVarint(), number = Number(tag >> 3n), wire = Number(tag & 7n);
      if (number === 1 && wire === 0) schemaVersion = Number(readVarint());
      else if (number === 2 && wire === 2) storeEpoch = readBytes();
      else if (number === 3 && wire === 0) position = readVarint();
      else if (number === 4 && wire === 2) payload = readBytes();
      else if (wire === 0) void readVarint();
      else if (wire === 2) void readBytes();
      else throw new Error('unsupported protobuf wire type');
    }
    if (schemaVersion === undefined || storeEpoch === undefined || position === undefined || payload === undefined) throw new Error('incomplete protobuf envelope');
    const epochText = storeEpoch.length === 16 ? Buffer.from(storeEpoch).toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : new TextDecoder().decode(storeEpoch);
    return {schemaVersion, storeEpoch: epochText, position, payload};
  },
  async writeEnvelope(log: OriginalPhysicalLog, group: bigint, envelope: LogEnvelope, sync: boolean): Promise<void> {
    if (log instanceof NodePhysicalLog || log instanceof RawPhysicalLog) return await log.replace(group, envelope, sync);
    throw unsupported('foreign log owner');
  },
};
