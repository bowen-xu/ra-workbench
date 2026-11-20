// Original core/notes/assets.rs. One content owner; cancellation at every original chunk boundary.
import {createHash, randomUUID} from 'node:crypto';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {mkdir, open, access, rename, rm, realpath, readFile} from 'node:fs/promises';
import path from 'node:path';
import type {AppStore} from '../storage/app-store.mts';
import type {Connection} from '../storage/connection.mts';
import {noteImageDisplayName} from '../content/index.mts';
import {NotesError} from './error.mts';
import {command} from './command-boundary.mts';
import {NoteTransferManager} from './transfer-manager.mts';
import {deferredTransaction} from './transaction.mts';
import {readText, type SqlRow} from './sql-values.mts';
const MAX_NOTE_ASSET_BYTES = 16 * 1024 * 1024;
const ASSET_IO_CHUNK_BYTES = 64 * 1024;
export class NoteAssetManager {
  constructor(private readonly transfer = new NoteTransferManager()) {}
  clone(): NoteAssetManager {return new NoteAssetManager(this.transfer.clone());}
  begin(): void {this.transfer.begin();}
  finish(): void {this.transfer.finish();}
  cancel(): boolean {return this.transfer.cancel();}
  checkCancelled(): void {this.transfer.checkCancelled();}
}
export interface NoteAssetImportRequest {readonly displayName: string; readonly mimeType: string; readonly bytes: Uint8Array}
export interface NoteAsset {readonly id: string; readonly displayName: string; readonly mimeType: string; readonly byteSize: bigint}
export const NoteAssetImportRequestSerde = defineSerde<NoteAssetImportRequest>({
  kind: 'transform', shape: {kind: 'struct', denyUnknown: false, fields: {
    displayName: {shape: {kind: 'string'}}, mimeType: {shape: {kind: 'string'}},
    bytes: {shape: {kind: 'array', item: {kind: 'u8'}}},
  }}, decode(value) {
    const fields = value as {displayName: string; mimeType: string; bytes: number[]};
    return {...fields, bytes: Uint8Array.from(fields.bytes)};
  }, encode(value) {
    const fields = value as NoteAssetImportRequest;
    return {...fields, bytes: Array.from(fields.bytes)};
  },
});
export const NoteAssetSerde = defineSerde<NoteAsset>({kind: 'struct', denyUnknown: false, fields: {
  id: {shape: {kind: 'string'}}, displayName: {shape: {kind: 'string'}}, mimeType: {shape: {kind: 'string'}},
  byteSize: {shape: {kind: 'usize'}},
}});
const trim = (value: string): string => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
function validateAssetRequest(request: NoteAssetImportRequest): void {
  if (request.bytes.length === 0 || request.bytes.length > MAX_NOTE_ASSET_BYTES) throw new NotesError('InvalidInput', '笔记附件必须介于 1 字节和 16 MB 之间');
  if (trim(request.displayName) === '' || [...request.displayName].length > 240) throw new NotesError('InvalidInput', '附件名称无效');
  if (trim(request.mimeType) === '' || Buffer.byteLength(request.mimeType) > 160 || !/^[\x00-\x7f]*$/.test(request.mimeType)) throw new NotesError('InvalidInput', '附件 MIME 类型无效');
}
function hashAssetBytes(manager: NoteAssetManager, bytes: Uint8Array): string {
  const hasher = createHash('sha256');
  for (let start = 0; start < bytes.length; start += ASSET_IO_CHUNK_BYTES) {manager.checkCancelled(); hasher.update(bytes.subarray(start, start + ASSET_IO_CHUNK_BYTES));}
  return hasher.digest('hex');
}
async function exists(filename: string): Promise<boolean> {try {await access(filename); return true;} catch {return false;}}
export async function importNoteAssetFrom(store: AppStore, manager: NoteAssetManager, request: NoteAssetImportRequest): Promise<NoteAsset> {
  await using contentRead = await store.contentRead();
  await store.ensureContentImportCapacity(BigInt(request.bytes.length));
  const asset = await store.query(connection => importNoteAssetAt(connection, store.contentDirectory(), manager, request));
  store.retainContentForSession(asset.id); return asset;
}
export async function importNoteAssetAt(connection: Connection, directory: string, manager: NoteAssetManager, request: NoteAssetImportRequest): Promise<NoteAsset> {
  validateAssetRequest(request);
  const id = hashAssetBytes(manager, request.bytes), relativePath = `${id.slice(0, 2)}/${id.slice(2, 4)}/${id}`, destination = path.join(directory, relativePath);
  let temporary: string | null = null;
  if (!await exists(destination)) {
    const parent = path.dirname(destination); await mkdir(parent, {recursive: true});
    const filename = path.join(parent, `.note-asset-${randomUUID()}.tmp`);
    try {
      const file = await open(filename, 'w');
      try {
        for (let start = 0; start < request.bytes.length; start += ASSET_IO_CHUNK_BYTES) {
          manager.checkCancelled(); const chunk = request.bytes.subarray(start, start + ASSET_IO_CHUNK_BYTES);
          let offset = 0; while (offset < chunk.length) {const written = await file.write(chunk.subarray(offset)); if (written.bytesWritten === 0) throw new Error('failed to write whole buffer'); offset += written.bytesWritten;}
        }
        // FileHandle writes have no buffered Write layer; closing flushes the same userspace boundary.
        manager.checkCancelled();
      } finally {await file.close();}
    } catch (cause) {await rm(filename, {force: true}).catch(() => {}); throw cause;}
    temporary = filename;
  }
  try {
    await deferredTransaction(connection, async transaction => {
      await transaction.run(`insert into content_objects (sha256, relative_path, mime_type, byte_size, created_at)
             values (?1, ?2, ?3, ?4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
             on conflict(sha256) do nothing`, [id, relativePath, request.mimeType, BigInt(request.bytes.length)]);
      manager.checkCancelled();
      if (temporary !== null) {
        try {await rename(temporary, destination); temporary = null;} catch (cause) {if (!await exists(destination)) throw cause;}
      }
    });
  } catch (cause) {if (temporary !== null) await rm(temporary, {force: true}).catch(() => {}); throw cause;}
  if (temporary !== null) await rm(temporary, {force: true}).catch(() => {});
  return {id, displayName: noteImageDisplayName(id, request.mimeType) ?? trim(request.displayName), mimeType: request.mimeType, byteSize: BigInt(request.bytes.length)};
}
export function importNoteAsset(store: AppStore, manager: NoteAssetManager, request: NoteAssetImportRequest): Promise<NoteAsset> {
  return command(async () => {manager.begin(); try {return await store.blocking(owner => importNoteAssetFrom(owner, manager.clone(), request));} finally {manager.finish();}});
}
export function cancelNoteAssetImport(manager: NoteAssetManager): boolean {return manager.cancel();}
export async function readNoteAssetFrom(store: AppStore, id: string): Promise<Uint8Array> {
  await using contentRead = await store.contentRead();
  const bytes = await store.query(connection => readNoteAssetAt(connection, store.contentDirectory(), id));
  store.retainContentForSession(id); return bytes;
}
export async function readNoteAssetAt(connection: Connection, directory: string, id: string): Promise<Uint8Array> {
  if (!/^[0-9a-fA-F]{64}$/.test(id)) throw new NotesError('InvalidInput', '附件 ID 无效');
  const row = await connection.get('select relative_path from content_objects where sha256 = ?1', [id]) as SqlRow | undefined;
  if (row === undefined) throw new NotesError('NotFound');
  let file: string, root: string;
  try {file = await realpath(path.join(directory, readText(row, 'relative_path'))); root = await realpath(directory);} catch (cause) {throw NotesError.fromIo(cause instanceof Error ? cause : new Error(String(cause)));}
  const relative = path.relative(root, file);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new NotesError('InvalidInput', '附件路径不属于对象存储');
  try {return await readFile(file);} catch (cause) {throw NotesError.fromIo(cause instanceof Error ? cause : new Error(String(cause)));}
}
export function readNoteAsset(store: AppStore, id: string): Promise<Uint8Array> {return command(() => store.blocking(owner => readNoteAssetFrom(owner, id)));}
