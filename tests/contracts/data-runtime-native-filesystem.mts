import {open, unlink, rename, access} from 'node:fs/promises';
import type {FileHandle} from 'node:fs/promises';
import type {ManagedFileSystem, ManagedHandle, ManagedReader, ManagedWriter, SeekFrom} from '../../packages/data-runtime/src/extent/file-system.mts';
/** Real-file delegate for the migrated original extent/short-I/O tests; not a SQLite VFS. */
export class NativeHandle implements ManagedHandle {
  private references = 1;
  constructor(readonly file: FileHandle) {}
  retain(): NativeHandle {this.references++; return this;}
  truncate(offset: bigint): Promise<void> {return this.file.truncate(Number(offset));}
  async fileSize(): Promise<bigint> {return (await this.file.stat({bigint: true})).size;}
  sync(): Promise<void> {return this.file.sync();}
  async close(): Promise<void> {if (--this.references === 0) await this.file.close();}
}
export class NativeReader implements ManagedReader {
  protected offset = 0n;
  constructor(readonly handle: NativeHandle) {handle.retain();}
  async read(buffer: Uint8Array): Promise<number> {const {bytesRead} = await this.handle.file.read(buffer, 0, buffer.length, Number(this.offset)); this.offset += BigInt(bytesRead); return bytesRead;}
  async seek(position: SeekFrom): Promise<bigint> {
    this.offset = position.kind === 'start' ? position.offset : position.kind === 'current' ? this.offset + position.offset : await this.handle.fileSize() + position.offset;
    if (this.offset < 0n) throw new Error('negative seek'); return this.offset;
  }
  close(): Promise<void> {return this.handle.close();}
}
export class NativeWriter extends NativeReader implements ManagedWriter {
  failAfterPartial = false;
  maxWrite = Number.MAX_SAFE_INTEGER;
  async write(bytes: Uint8Array): Promise<number> {
    if (this.failAfterPartial) {await this.handle.file.write(bytes.subarray(0, Math.min(bytes.length,3)), 0, Math.min(bytes.length,3), Number(this.offset)); throw new Error('synthetic partial write error');}
    const limited = bytes.subarray(0,this.maxWrite); const {bytesWritten} = await this.handle.file.write(limited,0,limited.length,Number(this.offset));
    this.offset += BigInt(bytesWritten); return bytesWritten;
  }
  async flush(): Promise<void> {}
  truncate(offset: bigint): Promise<void> {return this.handle.truncate(offset);}
  async allocate(offset: bigint, size: bigint): Promise<void> {if (offset + size > await this.handle.fileSize()) await this.handle.truncate(offset + size);}
}
export class NativeFileSystem implements ManagedFileSystem<NativeHandle, NativeReader, NativeWriter> {
  async create(filename: string): Promise<NativeHandle> {return new NativeHandle(await open(filename, 'wx+'));}
  async open(filename: string, permission: 'read' | 'write'): Promise<NativeHandle> {return new NativeHandle(await open(filename,permission === 'read' ? 'r' : 'r+'));}
  delete(filename: string): Promise<void> {return unlink(filename);}
  rename(from: string, to: string): Promise<void> {return rename(from,to);}
  async newReader(handle: NativeHandle): Promise<NativeReader> {return new NativeReader(handle);}
  async newWriter(handle: NativeHandle): Promise<NativeWriter> {return new NativeWriter(handle);}
  deleteMetadata(filename: string): Promise<void> {return unlink(filename);}
  async existsMetadata(filename: string): Promise<boolean> {try {await access(filename);return true;} catch {return false;}}
}
export async function writeAll(writer: ManagedWriter, bytes: Uint8Array): Promise<void> {
  for (let offset = 0; offset < bytes.length;) {const count = await writer.write(bytes.subarray(offset)); if (!count) throw new Error('write zero'); offset += count;}
}
