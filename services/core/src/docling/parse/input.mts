/** Original settings/path/ownership/hash prefix, captured before any service wait. */
import { StoredObjectRead, StoredObjectReadError } from '../../content/stored-read.mts';
import type { AppStore } from '../../storage/app-store.mts';
import { observeAttachmentInputRecord } from '../attachment-questions.mts';
import { DoclingError } from '../error.mts';
import type { DoclingSettings } from '../model.mts';
import * as repository from '../repository.mts';
import { columnText } from '../../storage/sql-values.mts';

export type Input = readonly [DoclingSettings, string, string, string];

export async function prepare(store: AppStore, itemId: string, attachmentId: string): Promise<Input> {
  // Node Core already runs outside Electron main. The complete prefix owns its
  // guard and releases it before this Promise returns to service conversion.
  let settings: DoclingSettings;
  {
    const guard = await store.connection();
    try { settings = await repository.getSettings(guard.raw); }
    finally { await guard.close(); }
  }
  const record = await observeAttachmentInputRecord(store, attachmentId);
  if (record === undefined) {
    throw new DoclingError('Attachment', 'CAPABILITY_UNAVAILABLE: source.attachment_descriptor');
  }
  if (record === null) throw new DoclingError('Attachment', '找不到来源或附件');
  let filePath: string;
  {
    const guard = await store.connection();
    try {
      let relativePath: string | null = null;
      try {
        const row = await guard.raw.get('select relative_path, typeof(relative_path) as path_storage_type from content_objects where sha256 = ?1', [record.contentSha256]);
        if (row) relativePath = columnText(row.relative_path, 0, 'relative_path', row.path_storage_type);
      } catch (cause) { throw new DoclingError('Database', String(cause), { cause }); }
      if (relativePath === null) throw new DoclingError('Attachment', '找不到来源或附件');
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
  if (record.ownerId !== itemId) throw new DoclingError('Attachment', '附件不属于当前资源');
  return [settings, filePath, record.displayName, record.contentSha256];
}
