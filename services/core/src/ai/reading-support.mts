// Original core/ai/reading_support.rs, Workbench c54f796.
import {createHash} from 'node:crypto';
import {mkdir, realpath, writeFile, access} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import type {Connection} from '../storage/connection.mts';
import type {AppStore} from '../storage/app-store.mts';
import {Directory, readBoundedFile as readBounded} from '../agent/instructions/directory.mts';
import {AiError} from './error.mts';
import {selectionForRoute} from './llm-configuration.mts';
import {text, integer, optionalText, type SqlRow} from './sql-values.mts';
import {decodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
function readingDatabaseError(cause:unknown):AiError{if(!(cause instanceof Error))throw cause;return AiError.fromDatabase(cause);}
export class ReadingSupportError extends Error {constructor(readonly error: AiError) {super(error.message);} intoAiError(): AiError {return this.error;}}
export interface ParseRunRecord {id: string; jsonContent: JsonValue}
export class PaperReadingFacts {
  constructor(private readonly db: Connection) {}
  async latestParseRunWithSource(attachmentId: string, contentSha256: string): Promise<readonly [ParseRunRecord, string] | null> {
    let row: SqlRow | undefined; try {row = await this.db.get("select id, json_content from docling_parse_runs\n             where attachment_id = ?1 and content_sha256 = ?2\n               and parse_status in ('success', 'partial_success')\n               and json_content is not null\n             order by created_at desc, finished_at desc limit 1", [attachmentId, contentSha256]) as SqlRow | undefined;} catch (cause) {throw new ReadingSupportError(readingDatabaseError(cause));}
    if (!row) return null; const source = text(row, 'json_content'); try {return [{id: text(row, 'id'), jsonContent: decodeJsonValue(Buffer.from(source))}, source];} catch (cause) {throw new ReadingSupportError(new AiError('InvalidInput', `Docling JSON 无法解析：${cause}`));}
  }
  async hasStaleParseRun(attachmentId: string): Promise<boolean> {try {const row = await this.db.get("select exists(\n                select 1 from docling_parse_runs where attachment_id = ?1\n                  and parse_status in ('success', 'partial_success') and json_content is not null\n             ) as present", [attachmentId]) as SqlRow; return integer(row, 'present') !== 0n;} catch (cause) {throw new ReadingSupportError(readingDatabaseError(cause));}}
  async selectionForRoute(routeKind: string, routeId: string) {try {return await selectionForRoute(this.db, routeKind, routeId);} catch (cause) {if (!(cause instanceof Error)) throw cause; throw new ReadingSupportError(cause instanceof AiError ? cause : readingDatabaseError(cause));}}
  imageMetadata(hash: string) {return imageMetadata(this.db, hash);}
  async managedSnapshotReferences(snapshot: string): Promise<boolean> {try {const table = await this.db.get("select exists(select 1 from sqlite_master where type='table' and name='structured_resource_field_sources') as present") as SqlRow; if (integer(table, 'present') === 0n) return false; const row = await this.db.get("select exists(select 1 from structured_resource_field_sources where source_snapshot_id=?1) or exists(select 1 from structured_resource_drafts where source_snapshot_id=?1) or exists(select 1 from agent_text_read_scopes where json_extract(snapshot_json,'$.kind')='structuredEvidenceRead' and json_extract(snapshot_json,'$.snapshotId')=?1) as present", [snapshot]) as SqlRow; return integer(row, 'present') !== 0n;} catch (cause) {throw new ReadingSupportError(readingDatabaseError(cause));}}
}
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export interface StoredImageBytes {mimeType: string; bytes: Buffer}
export interface ImageMetadata {mimeType: string; byteSize: bigint}
export class PaperReadingImages {
  constructor(private readonly db: Connection, private readonly store: AppStore) {}
  async save(dataUrl: string): Promise<string> {
    if (!dataUrl.startsWith('data:image/png;base64,')) throw new ReadingSupportError(new AiError('InvalidInput', '图片截图必须是 PNG data URL'));
    const encoded = dataUrl.slice('data:image/png;base64,'.length); if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(encoded)) throw new ReadingSupportError(new AiError('InvalidInput', '图片截图不是有效的 base64'));
    const bytes = Buffer.from(encoded, 'base64'); if (bytes.length > MAX_IMAGE_BYTES) throw new ReadingSupportError(new AiError('InvalidInput', '单张结构化图片截图超过 20 MiB'));
    const sha256 = createHash('sha256').update(bytes).digest('hex'), relativePath = `ai-reading-images/${sha256.slice(0,2)}/${sha256.slice(2,4)}/${sha256}.png`;
    try {await using lock = await this.store.contentWrite(); const path = join(this.store.contentDirectory(), relativePath); let exists = true; try {await access(path);} catch {exists = false;} if (!exists) {await mkdir(dirname(path), {recursive: true}); await writeFile(path, bytes);}} catch (cause) {throw new ReadingSupportError(cause instanceof AiError ? cause : new AiError('TemporaryUnavailable'));}
    try {await this.db.run("insert into content_objects (sha256, relative_path, mime_type, byte_size, created_at)\n             values (?1, ?2, 'image/png', ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))\n             on conflict(sha256) do nothing", [sha256, relativePath, BigInt(bytes.length)]);} catch (cause) {throw new ReadingSupportError(readingDatabaseError(cause));} return sha256;
  }
  async read(hash: string): Promise<StoredImageBytes> {let row; try {row = await this.db.get('select relative_path,mime_type,byte_size from content_objects where sha256=?1', [hash]) as SqlRow | undefined;} catch (cause) {throw new ReadingSupportError(readingDatabaseError(cause));} await using lock = await this.store.contentRead(); return {mimeType: 'image/png', bytes: await readVerifiedImage(this.store.contentDirectory(), hash, row ? optionalText(row, 'relative_path') : null, row ? optionalText(row, 'mime_type') : null, row?.byte_size == null ? null : integer(row, 'byte_size'))};}
}
export async function imageMetadata(db: Connection, hash: string): Promise<ImageMetadata> {try {const row = await db.get('select mime_type,byte_size from content_objects where sha256=?1', [hash]) as SqlRow | undefined; if (!row) throw new AiError('TemporaryUnavailable'); return {mimeType: text(row, 'mime_type'), byteSize: integer(row, 'byte_size')};} catch (cause) {throw new ReadingSupportError(cause instanceof AiError ? cause : readingDatabaseError(cause));}}
function invalidImage(): AiError {return new AiError('InvalidInput', '论文上下文图片缓存缺失或损坏；请重新建立结构化阅读');}
export async function readVerifiedImage(root: string, hash: string, relative: string | null, mime: string | null, size: bigint | null): Promise<Buffer> {
  if (!/^[0-9a-f]{64}$/u.test(hash)) throw invalidImage(); const expected = `ai-reading-images/${hash.slice(0,2)}/${hash.slice(2,4)}/${hash}.png`; if (size === null || size <= 0n || size > BigInt(MAX_IMAGE_BYTES) || relative !== expected || mime !== 'image/png') throw invalidImage();
  const directories: Directory[] = [];
  try {let directory = await Directory.root(await realpath(root)); directories.push(directory); for (const part of ['ai-reading-images', hash.slice(0,2), hash.slice(2,4)]) {directory = await directory.child(part); directories.push(directory);} await using file = await directory.configFile(`${hash}.png`); if (!file || BigInt((await file.stat({bigint: true})).size) !== size) throw invalidImage(); const bytes = await readBounded(file, Number(size + 1n)); if (BigInt(bytes.length) !== size || createHash('sha256').update(bytes).digest('hex') !== hash || !bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw invalidImage(); return bytes;} catch {throw invalidImage();} finally {for (const directory of directories.reverse()) await directory[Symbol.asyncDispose]();}
}
