// Original literature_attachments/execute.rs. No Native RPC occurs while file/SQL owners are held.
import {randomUUID} from 'node:crypto';
import type {AttachmentPlanV1, ReadingPosition} from '@research-assistant/workbench-backend-sdk/attachments';
import type {CatalogAttachment} from '@research-assistant/workbench-backend-sdk/catalog';
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {F64BitsV1} from '@research-assistant/workbench-backend-sdk/duplicate-review';
import type {AppStore} from '../../storage/app-store.mts';
import type {Connection} from '../../storage/connection.mts';
import {StoredObjectRead} from '../../content/stored-read.mts';
import {PdfObjectError, type PdfImportSource} from '../../content/pdf-objects.mts';
import {AttachmentProgress, AttachmentFailure} from './failure.mts';
import type {AttachmentRequest, AttachmentResult} from './index.mts';
import {AttachmentResources} from './resources.mts';
import {remove} from './execute/remove.mts';
import * as transaction from './execute/transaction.mts';
export const text = (value: string): DataValue => ({kind: 'text', value});
export const optional = (value: string | null): DataValue => value === null ? {kind: 'null', value: null} : text(value);
export async function contentPath(db: Connection, contentDirectory: string, resources: AttachmentResources, attachmentId: string): Promise<string> {
  const progress = new AttachmentProgress('attachment-path'), relative = await relativePath(db, resources, attachmentId, progress);
  try {return (await StoredObjectRead.resolve(contentDirectory, relative)).intoLegacyPath();} catch (cause) {throw progress.stored(cause);}
}
export async function execute(store: AppStore, resources: AttachmentResources, request: AttachmentRequest, plan: AttachmentPlanV1 | null): Promise<AttachmentResult> {
  const progress = new AttachmentProgress('owner');
  if (request.kind === 'remove') return {kind: 'removed', value: await remove(store, resources, request.itemId, request.attachmentId)};
  let content;
  if (request.kind === 'attach' || request.kind === 'read' || request.kind === 'reveal') {
    if (request.kind === 'reveal' && request.attachmentIds.length === 0) throw progress.missing();
    try {content = await store.contentRead();} catch (cause) {throw progress.owner(cause);}
  }
  try {
    let db;
    try {db = await store.connection();} catch (cause) {throw progress.owner(cause);}
    let guardHeld = true;
    try {
      switch (request.kind) {
        case 'attach': return {kind: 'attachment', value: await attach(db.raw, store, resources, request.itemId, request.path)};
        case 'read': {
          const relative = await relativePath(db.raw, resources, request.attachmentId, progress); let read: StoredObjectRead;
          try {read = await StoredObjectRead.resolve(store.contentDirectory(), relative);} catch (cause) {throw progress.stored(cause);}
          await db.close(); guardHeld = false;
          try {return {kind: 'bytes', value: await read.read()};} catch (cause) {throw progress.io(cause);}
        }
        case 'reveal': {
          const paths: string[] = [];
          for (const id of request.attachmentIds) {const relative = await relativePath(db.raw, resources, id, progress); try {paths.push((await StoredObjectRead.resolve(store.contentDirectory(), relative)).intoLegacyPath());} catch (cause) {throw progress.stored(cause);}}
          try {await request.app.revealItemsInDirectory(paths);} catch (cause) {throw progress.fail('file_manager_error', `无法在系统文件管理器中显示附件：${cause instanceof Error ? cause.message : String(cause)}`);}
          return {kind: 'done'};
        }
        case 'rename': {
          if (plan?.kind !== 'rename') throw progress.fail('plugin_host_response_mismatch', '附件改名准备缺失。');
          progress.phase = 'rename'; progress.sql = 'statementFailed'; let affected;
          try {affected = await resources.write(db.raw, 'rename', [text(request.itemId), text(request.attachmentId), text(plan.displayName)]);} catch (cause) {throw progress.data(cause);}
          progress.sql = 'returned'; if (affected === 0n) throw progress.missing(); return {kind: 'done'};
        }
        case 'saveState': {
          if (plan?.kind !== 'saveReadingState') throw progress.fail('plugin_host_response_mismatch', '阅读状态准备缺失。');
          progress.phase = 'reading-state-save'; progress.sql = 'statementFailed'; const input = request.input;
          try {await resources.write(db.raw, 'reading-state-save', [text(input.itemId), text(input.attachmentId), {kind: 'integer', value: BigInt(input.pageIndex)}, {kind: 'real', value: plan.boundedZoom.toF64()}, optional(input.viewStateJson)]);} catch (cause) {throw progress.data(cause);} return {kind: 'done'};
        }
        case 'getState': {
          let rows; try {rows = await resources.read(db.raw, 'reading-state-get', [text(request.itemId), text(request.attachmentId)]);} catch (cause) {throw progress.data(cause);}
          const row = rows.rows[0]; let value: ReadingPosition | null = null;
          if (row !== undefined) {
            const bad = () => progress.data(resources.shapeError('reading-state-get'));
            if (row.length !== 3 || row[0]?.kind !== 'integer' || row[1]?.kind !== 'text' || !['null', 'text'].includes(row[2]?.kind ?? '')) throw bad();
            let bits; try {bits = F64BitsV1.parse(row[1].value);} catch {throw bad();}
            if (row[0].value < -2147483648n || row[0].value > 2147483647n) throw bad();
            value = {pageIndex: Number(row[0].value), zoom: bits.toF64(), viewStateJson: row[2]?.kind === 'text' ? row[2].value : null};
          }
          return {kind: 'state', value};
        }
        case 'isIndexed': return {kind: 'indexed', value: await scalarBool(db.raw, resources, 'is-indexed', [text(request.attachmentId)], progress)};
        case 'index': {
          await transaction.run(db, async (tx, progress) => {
            const write = async (phase: string, key: string, arguments_: DataValue[]) => {progress.phase = phase; try {await resources.write(tx, key, arguments_);} catch (cause) {throw progress.data(cause);}};
            await write('index-job-running', 'index-job-running', [text(request.attachmentId), {kind: 'integer', value: BigInt(request.pages.length)}]);
            await write('index-pages-delete', 'index-pages-delete', [text(request.attachmentId)]);
            for (const page of request.pages) await write('index-page-insert', 'index-page-insert', [text(request.attachmentId), {kind: 'integer', value: BigInt(page.pageIndex)}, text(page.text)]);
            await write('index-fts', 'index-fts', [text(request.itemId)]); await write('index-job-completed', 'index-job-completed', [text(request.attachmentId)]);
          }); return {kind: 'done'};
        }
        default: {const invalid: never = request; throw new TypeError(`Invalid attachment request: ${String(invalid)}`);}
      }
    } finally {if (guardHeld) await db.close();}
  } finally {content?.release();}
}
export async function relativePath(db: Connection, resources: AttachmentResources, id: string, progress: AttachmentProgress): Promise<string> {
  let rows; try {rows = await resources.read(db, 'content-path', [text(id)]);} catch (cause) {throw progress.data(cause);}
  const row = rows.rows[0]; if (row === undefined) throw progress.missing(); if (row.length !== 1 || row[0]?.kind !== 'text') throw progress.data(resources.shapeError('content-path')); return row[0].value;
}
export async function scalarBool(db: Connection, resources: AttachmentResources, key: string, args: DataValue[], progress: AttachmentProgress): Promise<boolean> {
  let rows; try {rows = await resources.read(db, key, args);} catch (cause) {throw progress.data(cause);}
  const row = rows.rows[0]; if (row?.length !== 1 || row[0]?.kind !== 'integer') throw progress.data(resources.shapeError(key)); return row[0].value !== 0n;
}
export function attach(db: Connection, store: AppStore, resources: AttachmentResources, itemId: string, path: string): Promise<CatalogAttachment> {return attachSource(db, store, resources, itemId, store.pdfObjects().fileSource(path));}
export async function attachSource(db: Connection, store: AppStore, resources: AttachmentResources, itemId: string, source: PdfImportSource): Promise<CatalogAttachment> {
  const progress = new AttachmentProgress('attach-active-parent'); if (!await scalarBool(db, resources, 'active-parent', [text(itemId)], progress)) throw progress.missing();
  const objects = store.pdfObjects().inSnapshot(db); progress.phase = 'attach-probe'; let proof;
  try {proof = await objects.probePdfSource(source);} catch (cause) {throw progress.pdf(cause);}
  progress.phase = 'attach-duplicate'; if (await scalarBool(db, resources, 'same-item-hash', [text(itemId), text(proof.sha256())], progress)) throw progress.fail('attachment_duplicate', '此文献已包含内容相同的 PDF，不能重复添加');
  progress.phase = 'content-publish'; let published;
  try {published = await objects.publishPdf(proof);} catch (cause) {if (cause instanceof PdfObjectError && cause.kind === 'Database') progress.sql = 'statementFailed'; throw progress.pdf(cause);}
  progress.sql = 'returned'; progress.contentPublishReturned = true; const id = randomUUID(); progress.attachmentId = id; const metadata = proof.sourceMetadata();
  progress.phase = 'attach-insert'; progress.sql = 'statementFailed';
  try {await resources.write(db, 'insert', [text(id), text(itemId), text(published.sha256), text(metadata.displayName), text(metadata.sourcePath)]);} catch (cause) {throw progress.data(cause);}
  progress.sql = 'returned'; progress.attachmentInsertReturned = true; progress.phase = 'attach-other-items'; let rows;
  try {rows = await resources.read(db, 'other-items', [text(published.sha256), text(itemId)]);} catch (cause) {throw progress.data(cause);}
  for (const row of rows.rows) {
    if (row.length !== 1 || row[0]?.kind !== 'text') throw progress.data(resources.shapeError('other-items'));
    progress.phase = 'attach-duplicate-insert'; progress.sql = 'statementFailed';
    try {await resources.write(db, 'duplicate-insert', [text(randomUUID()), text(itemId), text(row[0].value), text('content_hash'), {kind: 'real', value: 1}]);} catch (cause) {throw progress.data(cause);}
    progress.sql = 'returned'; progress.duplicateInsertReturns++;
  }
  return {id, displayName: metadata.displayName, mimeType: 'application/pdf', byteSize: published.byteSize, contentSha256: published.sha256};
}
