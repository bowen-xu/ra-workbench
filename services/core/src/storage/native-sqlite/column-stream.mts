import {createHash} from 'node:crypto';
import {fstatSync, writeSync} from 'node:fs';
import type {TextColumnStreamResult} from '../connection.mts';
import {copyBytes, type Api} from './api.mts';
import {NativeSqliteError} from './types.mts';

const CHUNK_BYTES = 64 * 1024;
interface Source {
  readonly api: Api;
  readonly handle: unknown;
  next(): Promise<boolean>;
}

/** Called only while the physical statement's exclusive owner is held. No
 * pointer survives its row, and no whole TEXT value crosses the worker port. */
export async function streamTextColumn(source: Source, descriptor: number, cancelled: () => boolean, maxBytes = Number.MAX_SAFE_INTEGER): Promise<TextColumnStreamResult> {
  const check = (): void => {if (cancelled()) throw new Error('SQLITE_COLUMN_STREAM_CANCELLED');};
  check();
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError('SQLITE_COLUMN_STREAM_LIMIT_INVALID');
  if (!Number.isSafeInteger(descriptor) || descriptor < 0) throw new TypeError('SQLITE_COLUMN_STREAM_DESCRIPTOR_INVALID');
  const file = fstatSync(descriptor, {bigint: true});
  if (!file.isFile() || file.size !== 0n) throw new TypeError('SQLITE_COLUMN_STREAM_DESCRIPTOR_INVALID');
  const digest = createHash('sha256');
  let rows = 0, byteSize = 0;
  const write = (bytes: Uint8Array): void => {
    for (let offset = 0; offset < bytes.length;) {
      check();
      if (!Number.isSafeInteger(byteSize + bytes.length - offset)) throw new RangeError('SQLITE_COLUMN_STREAM_RANGE');
      if (byteSize + bytes.length - offset > maxBytes) throw new RangeError('SQLITE_COLUMN_STREAM_LIMIT');
      let count: number;
      try {count = writeSync(descriptor, bytes, offset, bytes.length - offset, byteSize);}
      catch (cause) {throw new NativeSqliteError(10, 'column_stream_write', {cause});}
      if (count <= 0) throw new NativeSqliteError(10, 'column_stream_write');
      digest.update(bytes.subarray(offset, offset + count)); offset += count; byteSize += count;
    }
  };
  const header = Buffer.alloc(9);
  for (;;) {
    check();
    if (!await source.next()) break;
    check();
    // Capture storage class before sqlite3_column_text can perform conversion.
    const type = source.api.columnType(source.handle, 0);
    if (!Number.isInteger(type) || type < 1 || type > 5) throw new NativeSqliteError(20, 'invalid_column_type');
    const pointer = type === 3 ? source.api.text(source.handle, 0) : null;
    const length: number = type === 3 ? source.api.bytes(source.handle, 0) : 0;
    if (!Number.isSafeInteger(length) || length < 0 || length > 0 && pointer == null) throw new NativeSqliteError(20, 'invalid_column_type');
    header.writeUInt8(type); header.writeBigUInt64BE(BigInt(length), 1); write(header);
    if (type === 3) {
      const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
      for (let offset = 0; offset < length;) {
        check(); const count = Math.min(CHUNK_BYTES, length - offset), bytes = copyBytes(pointer, count, offset);
        try {decoder.decode(bytes, {stream: true});}
        catch (cause) {throw new NativeSqliteError(20, 'invalid_column_type', {cause});}
        write(bytes); offset += count;
      }
      try {decoder.decode();} catch (cause) {throw new NativeSqliteError(20, 'invalid_column_type', {cause});}
    }
    if (rows === Number.MAX_SAFE_INTEGER) throw new RangeError('SQLITE_COLUMN_STREAM_RANGE');
    rows++;
  }
  check();
  const after = fstatSync(descriptor, {bigint: true});
  if (!after.isFile() || after.dev !== file.dev || after.ino !== file.ino || after.size !== BigInt(byteSize))
    throw new Error('SQLITE_COLUMN_STREAM_DESCRIPTOR_CHANGED');
  return {rows, byteSize, sha256: digest.digest('hex')};
}
