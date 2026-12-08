import assert from 'node:assert/strict';
import {mkdtemp, open, rm, type FileHandle} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import os from 'node:os';
import type {TestContext} from 'node:test';
import type {Connection, TextColumnStreamResult} from '../../src/storage/connection.mts';
import {NativeConnection} from '../../src/storage/native-sqlite/connection.mts';
import {WorkerConnection} from '../../src/storage/native-sqlite/worker-connection.mts';
import {sqliteLibraryResource} from '../../src/app/sqlite-library-resource.mts';

export const libraryPath = sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY);
export async function fixture(t: TestContext, worker = true, encoding = 'UTF-8'): Promise<{
  readonly db: Connection; readonly directory: string; readonly filename: string;
  lease(): Promise<FileHandle>;
}> {
  const directory = await mkdtemp(join(os.tmpdir(), 'ra-column-stream-')), filename = join(directory, 'data.sqlite');
  const db = worker ? await WorkerConnection.open(filename, {libraryPath}) : await NativeConnection.open(filename, {libraryPath});
  const files: FileHandle[] = [];
  t.after(async () => {try {await db.close();} finally {for (const file of files) await file.close(); await rm(directory, {recursive: true, force: true});}});
  assert.ok(['UTF-8', 'UTF-16le', 'UTF-16be'].includes(encoding)); await db.exec(`PRAGMA encoding='${encoding}'`);
  return {db, directory, filename, async lease() {const file = await open(join(directory, `lease-${files.length}`), 'wx+', 0o600); files.push(file); return file;}};
}
export async function records(file: FileHandle, result: TextColumnStreamResult): Promise<{type: number; bytes: Buffer}[]> {
  const bytes = await file.readFile();
  assert.equal(bytes.length, result.byteSize); assert.equal(createHash('sha256').update(bytes).digest('hex'), result.sha256);
  const output: {type: number; bytes: Buffer}[] = [];
  for (let offset = 0; offset < bytes.length;) {
    assert.ok(offset + 9 <= bytes.length); const type = bytes.readUInt8(offset), size = Number(bytes.readBigUInt64BE(offset + 1)); offset += 9;
    assert.ok(Number.isSafeInteger(size) && offset + size <= bytes.length);
    output.push({type, bytes: bytes.subarray(offset, offset + size)}); offset += size;
  }
  assert.equal(output.length, result.rows); return output;
}
