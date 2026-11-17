// Original core/notes/revision_assets.rs, c54f796; historical assets gate garbage collection.
import type {Connection} from '../storage/connection.mts';
import type {NoteDocument, NoteDocumentBlock} from './model.mts';
import {NoteDocumentSerde} from './model.mts';
import {validateDocument} from './document-validation.mts';
import {NotesError} from './error.mts';
import {readText, readOptionalText, requiredRow, jsonText, type SqlRow} from './sql-values.mts';
import {deferredTransaction} from './transaction.mts';
const BACKFILL_BATCH_SIZE = 100n, AUTOSAVE_RETENTION_DAYS = 14, IMPORTANT_RETENTION_DAYS = 30;
export type RevisionAssetBackfillProgress = {readonly kind: 'complete'} | {readonly kind: 'pending'; readonly processed: bigint}
  | {readonly kind: 'blocked'; readonly errorCode: string};
export function assetIdsFromDocument(document: NoteDocument): string[] {
  try {validateDocument(document);} catch (cause) {throw new NotesError('InvalidInput', cause instanceof Error ? cause.message : String(cause));}
  const output = new Set<string>();
  const visit = (blocks: readonly NoteDocumentBlock[]): void => {
    for (const block of blocks) {
      const id = jsonText(block.content, 'assetId'); if (jsonText(block.content, 'kind') === 'asset' && id !== undefined) output.add(id.replace(/[A-Z]/gu, char => char.toLowerCase()));
      visit(block.children);
    }
  };
  visit(document.blocks); return [...output].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}
export async function replaceRevisionAssets(transaction: Connection, revisionId: string, document: NoteDocument): Promise<void> {
  await transaction.run('delete from note_revision_assets where revision_id = ?1', [revisionId]);
  for (const id of assetIdsFromDocument(document)) await transaction.run('insert into note_revision_assets (revision_id, content_sha256) values (?1, ?2)', [revisionId, id]);
}
async function markBackfillBlocked(connection: Connection, errorCode: string): Promise<void> {
  await connection.run(`update content_gc_state set backfill_status = 'blocked', job_state = 'failed',
             last_error_code = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         where id = 1`, [errorCode]);
}
export async function backfillRevisionAssetsBatch(connection: Connection): Promise<RevisionAssetBackfillProgress> {
  const state = await requiredRow(connection, 'select backfill_status, backfill_cursor from content_gc_state where id = 1', []),
    status = readText(state, 'backfill_status'), cursor = readOptionalText(state, 'backfill_cursor');
  if (status === 'complete') return {kind: 'complete'};
  if (status === 'blocked') return {kind: 'blocked', errorCode: readOptionalText(await requiredRow(connection,
    'select last_error_code from content_gc_state where id = 1', []), 'last_error_code') ?? 'revision_asset_backfill_blocked'};
  await connection.run(`update content_gc_state set backfill_status = 'running', job_state = 'running',
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = 1`, []);
  const revisions = await connection.all(`select id, document_json from note_revisions
             where ?1 is null or id > ?1 order by id limit ?2`, [cursor, BACKFILL_BATCH_SIZE]) as SqlRow[];
  if (revisions.length === 0) {
    await connection.run(`update content_gc_state set backfill_status = 'complete', job_state = 'idle',
                 backfill_cursor = null, last_error_code = null,
                 updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = 1`, []); return {kind: 'complete'};
  }
  // An explicit rollback must finish before the blocked state is published outside the failed batch.
  await connection.exec('BEGIN DEFERRED');
  let lastId: string | null = null, blocked: string | null = null;
  try {
    for (const row of revisions) {
      const revisionId = readText(row, 'id'), raw = readText(row, 'document_json'); let document: NoteDocument;
      try {document = NoteDocumentSerde.decode(new TextEncoder().encode(raw));} catch {blocked = 'revision_document_invalid_json'; break;}
      try {await replaceRevisionAssets(connection, revisionId, document);} catch {blocked = 'revision_asset_reconciliation_failed'; break;}
      lastId = revisionId;
    }
    if (blocked !== null) {
      await connection.exec('ROLLBACK'); await markBackfillBlocked(connection, blocked); return {kind: 'blocked', errorCode: blocked};
    }
    await connection.run(`update content_gc_state set backfill_cursor = ?1, backfill_status = 'pending',
             job_state = 'idle', last_error_code = null,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = 1`, [lastId]);
    await connection.exec('COMMIT'); return {kind: 'pending', processed: BigInt(revisions.length)};
  } catch (cause) {try {await connection.exec('ROLLBACK');} catch { /* Original Drop best-effort; owner still receives original error. */ } throw cause;}
}
export async function revisionAssetBackfillStatus(connection: Connection): Promise<string> {
  const row = await connection.get('select backfill_status from content_gc_state where id = 1', []) as SqlRow | undefined;
  if (row === undefined) throw new NotesError('NotFound'); return readText(row, 'backfill_status');
}
export function pruneRevisionsAt(connection: Connection, now: string): Promise<bigint> {
  return deferredTransaction(connection, async transaction => {
    const result = await transaction.run(`delete from note_revisions
         where is_pinned = 0
           and (
             (reason = 'autosave'
               and julianday(created_at) < julianday(?1, ?2))
             or
             (reason <> 'autosave'
               and julianday(created_at) < julianday(?1, ?3))
           )`, [now, `-${AUTOSAVE_RETENTION_DAYS} days`, `-${IMPORTANT_RETENTION_DAYS} days`]); return BigInt(result.changes);
  });
}
export async function pruneRevisions(connection: Connection): Promise<bigint> {
  return pruneRevisionsAt(connection, readText(await requiredRow(connection, "select strftime('%Y-%m-%dT%H:%M:%fZ', 'now') as value", []), 'value'));
}
