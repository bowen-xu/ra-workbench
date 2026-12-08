/** Original settings/path/ownership/hash prefix, captured before any service wait. */
import { StoredObjectRead, StoredObjectReadError } from '../../content/stored-read.mts';
import type { AppStore } from '../../storage/app-store.mts';
import { hasAttachmentDescriptorProvider, observeAttachmentInputRecord } from '../attachment-questions.mts';
import { DoclingError } from '../error.mts';
import type { DoclingSettings } from '../model.mts';
import * as repository from '../repository.mts';
import {columnText} from '../../storage/sql-values.mts';

export type Input = readonly [DoclingSettings, string, string, string];

export async function prepare(store: AppStore, itemId: string, attachmentId: string): Promise<Input> {
  // Node Core already runs outside Electron main. The complete prefix owns its
  // guard and releases it before this Promise returns to service conversion.
  return capture(store, itemId, attachmentId);
}

async function captureProvided(store: AppStore, itemId: string, attachmentId: string): Promise<Input> {
  let settings: DoclingSettings;
  {
    const guard = await store.connection();
    try { settings = await repository.getSettings(guard.raw); }
    finally { await guard.close(); }
  }
  const record = await observeAttachmentInputRecord(store, attachmentId);
  if (record === undefined) return captureWithSource(store, false, null, itemId, attachmentId);
  if (record === null) throw new DoclingError('Attachment', '找不到文献或附件');
  let filePath: string;
  {
    const guard = await store.connection();
    try {
      let relativePath: string | null = null;
      try {
        const row = await guard.raw.get('select relative_path, typeof(relative_path) as path_storage_type from content_objects where sha256 = ?1', [record.contentSha256]);
        if (row) relativePath = columnText(row.relative_path, 0, 'relative_path', row.path_storage_type);
      } catch (cause) { throw new DoclingError('Database', String(cause), { cause }); }
      if (relativePath === null) throw new DoclingError('Attachment', '找不到文献或附件');
      try {
        filePath = (await StoredObjectRead.resolve(store.contentDirectory(), relativePath)).intoLegacyPath();
      } catch (cause) {
        if (cause instanceof StoredObjectReadError) {
          const message = cause.kind === 'missing_file'
            ? '附件文件已不存在'
            : cause.kind === 'unsafe_path'
              ? '附件存储路径不安全'
              : `文件操作失败：${cause.cause instanceof Error ? cause.cause.message : String(cause.cause)}`;
          throw new DoclingError('Attachment', message, { cause });
        }
        throw new DoclingError('Attachment', String(cause), { cause });
      }
    } finally { await guard.close(); }
  }
  if (record.ownerId !== itemId) throw new DoclingError('Attachment', '附件不属于当前文献');
  return [settings, filePath, record.displayName, record.contentSha256];
}

async function capture(store: AppStore, itemId: string, attachmentId: string): Promise<Input> {
  const source = store.paperReadingSource();
  if (source === null && hasAttachmentDescriptorProvider(store)) {
    return captureProvided(store, itemId, attachmentId);
  }
  return captureWithSource(
    store,
    source !== null,
    source === null ? null : (connection, contentDir, id) => source.attachmentPath(connection, contentDir, id),
    itemId,
    attachmentId,
  );
}

async function captureWithSource(
  store: AppStore,
  hasSource: boolean,
  resolveSourcePath: ((connection: Awaited<ReturnType<AppStore['connection']>>['raw'], contentDirectory: string, attachmentId: string) => Promise<string>) | null,
  itemId: string,
  attachmentId: string,
): Promise<Input> {
  const guard = await store.connection();
  try {
    const connection = guard.raw;
    const settings = await repository.getSettings(connection);
    const binding = store.nativeNoteTrace();
    let filePath: string;
    if (hasSource && resolveSourcePath !== null) {
      try { filePath = await resolveSourcePath(connection, store.contentDirectory(), attachmentId); }
      catch (cause) { throw new DoclingError('Attachment', String(cause), { cause }); }
    } else if (binding) {
      try {
        filePath = await binding.service.doclingAttachmentPath(connection, binding.packageKey, store.contentDirectory(), attachmentId);
      } catch (cause) {
        let message = `${String(cause)} [packageKey=${binding.packageKey}]`;
        const data = cause && typeof cause === 'object' && 'dataError' in cause ? cause.dataError : null;
        if (data && typeof data === 'object') {
          const detail = data as { resourceId: string; resourceVersion: number; code: string; phase: string; safeCause: string; sqliteCode?: string; sqliteExtendedCode?: number };
          message += ` [resourceId=${detail.resourceId} resourceVersion=${detail.resourceVersion} dataCode=${detail.code} phase=${detail.phase} safeCause=${detail.safeCause}]`;
          if (detail.sqliteCode != null) message += ` [sqliteCode=${detail.sqliteCode}]`;
          if (detail.sqliteExtendedCode != null) message += ` [sqliteExtendedCode=${detail.sqliteExtendedCode}]`;
        }
        throw new DoclingError('Attachment', message, { cause });
      }
    } else throw new DoclingError('Attachment', 'CAPABILITY_UNAVAILABLE: native.source.attachment_path');
    let attachmentItemId: string, displayName: string;
    try {
      const attachment = await connection.get('select item_id, display_name, typeof(item_id) as item_storage_type, typeof(display_name) as display_storage_type from attachments where id = ?1', [attachmentId]);
      if (!attachment) throw new Error('Query returned no rows');
      attachmentItemId = columnText(attachment.item_id, 0, 'item_id', attachment.item_storage_type);
      displayName = columnText(attachment.display_name, 1, 'display_name', attachment.display_storage_type);
    } catch (cause) { throw new DoclingError('Database', String(cause), { cause }); }
    if (attachmentItemId !== itemId) throw new DoclingError('Attachment', '附件不属于当前文献');
    const contentSha256 = await repository.contentSha256ForAttachment(connection, attachmentId);
    return [settings, filePath, displayName, contentSha256];
  } finally { await guard.close(); }
}
