// Original execute/remove.rs; exact physical gate precedes delete, retained content outlives attachment rows.
import {realpath, unlink} from 'node:fs/promises';
import {join} from 'node:path';
import type {AttachmentRemovalResult} from '@research-assistant/workbench-backend-sdk/attachments';
import type {AppStore} from '../../../storage/app-store.mts';
import {StoredObjectRead, StoredObjectReadError} from '../../../content/stored-read.mts';
import {PluginDataError} from '../../../data-interface/plugin-resources.mts';
import {AttachmentProgress} from '../failure.mts';
import type {AttachmentResources} from '../resources.mts';
import {text, relativePath} from '../execute.mts';
import * as transaction from './transaction.mts';
export async function remove(store: AppStore, resources: AttachmentResources, item: string, attachment: string): Promise<AttachmentRemovalResult> {
  const progress = new AttachmentProgress('remove-owner'); progress.attachmentId = attachment;
  let content; try {content = await store.contentWrite();} catch (cause) {throw progress.owner(cause);}
  try {
    let db; try {db = await store.connection();} catch (cause) {throw progress.owner(cause);}
    try {
      progress.phase = 'remove-header'; let rows;
      try {rows = await resources.read(db.raw, 'remove-header', [text(item), text(attachment)]);} catch (cause) {throw progress.data(cause);}
      const row = rows.rows[0]; if (row === undefined) throw progress.missing(); if (row.length !== 1 || row[0]?.kind !== 'text') throw progress.data(resources.shapeError('remove-header'));
      const hash = row[0].value, relative = await relativePath(db.raw, resources, attachment, progress); progress.phase = 'remove-path'; let source: string | null;
      try {
        source = (await StoredObjectRead.resolve(store.contentDirectory(), relative)).intoLegacyPath(); let raw;
        try {raw = await db.raw.get('select relative_path from content_objects where sha256=?1', [hash]); if (raw === undefined || typeof raw.relative_path !== 'string') throw new Error('query_returned_no_rows');} catch (cause) {throw progress.sqlError(cause);}
        let root: string; try {root = await realpath(store.contentDirectory());} catch (cause) {throw progress.io(cause);}
        if (join(root, raw.relative_path) !== source) throw progress.fail('storage_error', '附件存储路径不安全');
      } catch (cause) {if (cause instanceof StoredObjectReadError && (cause.kind === 'missing_file' || cause.kind === 'io' && (cause.cause as NodeJS.ErrnoException)?.code === 'ENOENT')) source = null; else if (cause instanceof StoredObjectReadError) throw progress.stored(cause); else throw cause;}
      let retained: boolean; try {retained = await store.isContentSessionRetained(hash);} catch (cause) {throw progress.owner(cause);}
      const referenced = await transaction.run(db, async (tx, progress) => {
        progress.phase = 'remove-delete'; progress.attachmentId = attachment;
        const inUse = () => progress.fail('attachment_in_use', '附件仍被已保存的研究上下文或证据引用，无法删除；原记录和文件均保留');
        const unused = (cause: unknown): unknown => foreignKey(cause) ? inUse() : progress.data(cause);
        // The owners settle their rows first: an anchor still cited by saved evidence keeps the attachment, the parse
        // runs kept only for the attachment go with it, and a browser capture row keeps its record without it.
        let cited;
        try {cited = await resources.read(tx, 'remove-referred-evidence', [text(attachment)]);} catch (cause) {throw unused(cause);}
        if (cited.rows.length !== 1 || cited.rows[0]?.length !== 1 || cited.rows[0][0]?.kind !== 'integer') throw progress.data(resources.shapeError('remove-referred-evidence'));
        if (cited.rows[0][0].value !== 0n) throw inUse();
        try {await resources.write(tx, 'remove-forget-parses', [text(attachment)]);} catch (cause) {throw unused(cause);}
        try {await resources.write(tx, 'remove-detach-captures', [text(attachment)]);} catch (cause) {throw progress.data(cause);}
        try {await resources.write(tx, 'remove-delete', [text(attachment), text(item)]);} catch (cause) {throw unused(cause);}
        progress.phase = 'remove-references'; let result;
        try {result = await tx.get('select exists(select 1 from content_object_references where content_sha256=?1)', [hash]); if (result === undefined) throw new Error('query_returned_no_rows');} catch (cause) {throw progress.sqlError(cause);}
        const value = Object.values(result)[0];
        if (typeof value !== 'bigint' && (typeof value !== 'number' || !Number.isSafeInteger(value))) throw progress.sqlError(new Error('Invalid column type: expected INTEGER'));
        const referenced = value !== 0n && value !== 0;
        progress.phase = 'remove-fts'; try {await resources.write(tx, 'remove-fts', [text(item)]);} catch (cause) {throw progress.data(cause);} return referenced;
      });
      if (referenced || retained) return {fileStatus: source === null ? 'missing' : 'retained', warning: null};
      let status = 'missing';
      if (source !== null) {try {await unlink(source); status = 'deleted';} catch (cause) {if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') return {fileStatus: 'cleanup_failed', warning: `ATTACHMENT_FILE_CLEANUP_FAILED：附件记录已删除，文件清理失败，保留待重试：${cause instanceof Error ? cause.message : String(cause)}`};}}
      let warning: string | null = null;
      try {await db.raw.run('delete from content_objects where sha256=?1 and not exists(select 1 from content_object_references where content_sha256=?1)', [hash]);} catch (cause) {warning = `ATTACHMENT_STORAGE_CLEANUP_FAILED：附件记录已删除，存储记录待清理：${cause instanceof Error ? cause.message : String(cause)}`;}
      return {fileStatus: status, warning};
    } finally {await db.close();}
  } finally {content.release();}
}
/** The engine's own foreign-key failure, or the same failure under the application's declared message or as a parent's delete reports it. */
function foreignKey(error: unknown): boolean {if (!(error instanceof PluginDataError)) return false; const original = error.originalSqlFailure?.message() ?? '';
  return error.sqliteExtendedCode === 787 || error.sqliteExtendedCode === 1811 && original.endsWith('FOREIGN KEY constraint failed');}
