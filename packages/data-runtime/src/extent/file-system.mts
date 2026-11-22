import {Account, FileLease} from '../extent.mts';
import {LogIoCounters} from '../io-counters.mts';

/** The original finite FileSystem port; concrete engine adapters retain physical ownership. */
export interface ManagedHandle {truncate(offset: bigint): Promise<void>; fileSize(): Promise<bigint>; sync(): Promise<void>; close(): Promise<void>;}
export type SeekFrom = {readonly kind: 'start'; readonly offset: bigint} | {readonly kind: 'end' | 'current'; readonly offset: bigint};
export interface ManagedReader {read(buffer: Uint8Array): Promise<number>; seek(position: SeekFrom): Promise<bigint>; close(): Promise<void>;}
export interface ManagedWriter {write(bytes: Uint8Array): Promise<number>; flush(): Promise<void>; seek(position: SeekFrom): Promise<bigint>;
  truncate(offset: bigint): Promise<void>; allocate(offset: bigint, size: bigint): Promise<void>; close(): Promise<void>;}
export interface ManagedFileSystem<Handle extends ManagedHandle, Reader extends ManagedReader, Writer extends ManagedWriter> {
  create(filename: string): Promise<Handle>; open(filename: string, permission: 'read' | 'write'): Promise<Handle>;
  delete(filename: string): Promise<void>; rename(from: string, to: string): Promise<void>;
  newReader(handle: Handle): Promise<Reader>; newWriter(handle: Handle): Promise<Writer>;
  deleteMetadata(filename: string): Promise<void>; existsMetadata(filename: string): Promise<boolean>;
}
export class ExtentHandle<Handle extends ManagedHandle> implements ManagedHandle {
  constructor(readonly inner: Handle, readonly lease: FileLease, readonly io: LogIoCounters) {}
  async truncate(offset: bigint): Promise<void> {this.lease.grow(offset); await this.inner.truncate(offset); this.lease.truncate(offset);}
  fileSize(): Promise<bigint> {return this.inner.fileSize();}
  sync(): Promise<void> {return this.io.sync(() => this.inner.sync());}
  async close(): Promise<void> {try {await this.inner.close();} finally {this.lease.close();}}
}
export class ExtentReader<Reader extends ManagedReader> implements ManagedReader {
  constructor(private readonly inner: Reader, private readonly lease: FileLease) {}
  read(buffer: Uint8Array): Promise<number> {return this.inner.read(buffer);}
  seek(position: SeekFrom): Promise<bigint> {return this.inner.seek(position);}
  async close(): Promise<void> {try {await this.inner.close();} finally {this.lease.close();}}
}
export class ExtentWriter<Writer extends ManagedWriter> implements ManagedWriter {
  constructor(private readonly inner: Writer, private readonly lease: FileLease, private readonly io: LogIoCounters, private offset: bigint) {}
  async write(bytes: Uint8Array): Promise<number> {
    const end = this.offset + BigInt(bytes.byteLength);
    if (end > 0xffff_ffff_ffff_ffffn) throw new Error('log extent overflow');
    this.lease.grow(end);
    const count = await this.io.write(() => this.inner.write(bytes)); this.offset += BigInt(count); return count;
  }
  flush(): Promise<void> {return this.inner.flush();}
  async seek(position: SeekFrom): Promise<bigint> {this.offset = await this.inner.seek(position); return this.offset;}
  async truncate(offset: bigint): Promise<void> {
    this.lease.grow(offset); await this.inner.truncate(offset);
    this.offset = await this.inner.seek({kind: 'current', offset: 0n}); this.lease.truncate(offset);
  }
  async allocate(offset: bigint, size: bigint): Promise<void> {
    const end = offset + size; if (end > 0xffff_ffff_ffff_ffffn) throw new Error('log allocation extent overflow');
    this.lease.grow(end); await this.inner.allocate(offset, size);
  }
  async close(): Promise<void> {try {await this.inner.close();} finally {this.lease.close();}}
}
export class ExtentFileSystem<Handle extends ManagedHandle, Reader extends ManagedReader, Writer extends ManagedWriter> {
  constructor(private readonly inner: ManagedFileSystem<Handle, Reader, Writer>, readonly account: Account, private readonly io: LogIoCounters) {}
  async create(filename: string): Promise<ExtentHandle<Handle>> {
    const inner = await this.inner.create(filename);
    try {return new ExtentHandle(inner, this.account.acquire(filename, await inner.fileSize()), this.io);}
    catch (cause) {
      const cleanup: unknown[] = [];
      try {await inner.close();} catch (error) {cleanup.push(error);}
      try {await this.inner.delete(filename);} catch (error) {cleanup.push(error);}
      if (cleanup.length > 0) throw new AggregateError([cause, ...cleanup], 'LOG_EXTENT_CREATE_CLEANUP_FAILED', {cause});
      throw cause;
    }
  }
  async open(filename: string, permission: 'read' | 'write'): Promise<ExtentHandle<Handle>> {
    const inner = await this.inner.open(filename, permission);
    try {return new ExtentHandle(inner, this.account.acquire(filename, await inner.fileSize()), this.io);}
    catch (cause) {try {await inner.close();} catch (cleanup) {throw new AggregateError([cause, cleanup], 'LOG_EXTENT_OPEN_CLEANUP_FAILED', {cause});} throw cause;}
  }
  async delete(filename: string): Promise<void> {await this.inner.delete(filename); this.account.unlink(filename);}
  async rename(from: string, to: string): Promise<void> {
    this.account.assertRename(from, to); await this.inner.rename(from, to); this.account.rename(from, to);
  }
  async newReader(handle: ExtentHandle<Handle>): Promise<ExtentReader<Reader>> {return new ExtentReader(await this.inner.newReader(handle.inner), handle.lease.retain());}
  async newWriter(handle: ExtentHandle<Handle>): Promise<ExtentWriter<Writer>> {
    const inner = await this.inner.newWriter(handle.inner);
    try {const offset = await inner.seek({kind: 'current', offset: 0n}); return new ExtentWriter(inner, handle.lease.retain(), this.io, offset);}
    catch (cause) {try {await inner.close();} catch (cleanup) {throw new AggregateError([cause, cleanup], 'LOG_EXTENT_WRITER_CLEANUP_FAILED', {cause});} throw cause;}
  }
  deleteMetadata(filename: string): Promise<void> {return this.inner.deleteMetadata(filename);}
  existsMetadata(filename: string): Promise<boolean> {return this.inner.existsMetadata(filename);}
}
