// Original metadata_projection.rs: resumable metadata-only preparation, then one coherent snapshot.
import type {Connection} from '../../storage/connection.mts';
import {NotesError} from '../error.mts';
import {readText, readOptionalText, readInteger, readBoolean, requiredRow, type SqlRow} from '../sql-values.mts';
import {CatalogSnapshot} from './snapshot.mts';
import {readRevision} from './index.mts';
interface BatchBudget {remaining: bigint | null}
export function snapshot(connection: Connection, scope: string): Promise<CatalogSnapshot> {return snapshotWithBudget(connection, scope, null);}
export function snapshotWithBudget(connection: Connection, scope: string, batches: bigint | null): Promise<CatalogSnapshot> {
  return snapshotBetween(connection, scope, async () => {}, {remaining: batches});
}
/** Original test-only between() callback; it does not replace the actual SQLite owner. */
export function snapshotWith(connection: Connection, scope: string, between: () => Promise<void>): Promise<CatalogSnapshot> {
  return snapshotBetween(connection, scope, between, {remaining: null});
}
async function snapshotBetween(connection: Connection, scope: string, between: () => Promise<void>, budget: BatchBudget): Promise<CatalogSnapshot> {
  for (let attempt = 0; attempt < 3; attempt++) {
    await prepare(connection, scope, budget); await between(); const tx = await CatalogSnapshot.begin(connection);
    try {
      const pending = readBoolean(await requiredRow(connection,
        "select exists(select 1 from note_catalog_metadata_pending m join note_page_catalog c on c.id=m.page_id where case when ?1='live' then c.status<>'trashed' else c.status=?1 end) as value", [scope]), 'value');
      if (!pending) {
        const row = await requiredRow(connection, "select count(*) as errors,min(e.cause) as cause from note_catalog_projection_errors e join note_page_catalog c on c.id=e.page_id where case when ?1='live' then c.status<>'trashed' else c.status=?1 end", [scope]);
        const errors = readInteger(row, 'errors');
        if (errors > 0n) throw new NotesError('IndexFailed',
          `note_catalog_invalid_text：${errors} 个笔记块无法建立搜索投影，请检查原始文档后重试。原因：${readOptionalText(row, 'cause') ?? ''}`);
        return tx;
      }
      await tx.rollback();
    } catch (cause) {await tx[Symbol.asyncDispose](); throw cause;}
  }
  throw new NotesError('CatalogChanged', await readRevision(connection));
}
async function prepare(connection: Connection, scope: string, budget: BatchBudget): Promise<void> {
  for (;;) {
    const tx = await CatalogSnapshot.begin(connection);
    try {
      const rows = await connection.all("select m.page_id from note_catalog_metadata_pending m join note_page_catalog c on c.id=m.page_id where case when ?1='live' then c.status<>'trashed' else c.status=?1 end order by m.page_id limit 100", [scope]) as SqlRow[];
      if (rows.length === 0) {await tx.commit(); return;}
      if (budget.remaining === 0n) throw new NotesError('CatalogPreparing');
      for (const row of rows) {
        const id = readText(row, 'page_id');
        await connection.run(`insert into note_catalog_metadata_text(page_id,search_text,folded_text)
                select page_id,search_text,folded_text from note_catalog_metadata_text_values where page_id=?1
                on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text`, [id]);
        await connection.run('delete from note_catalog_metadata_pending where page_id=?1', [id]);
      }
      await tx.commit(); if (budget.remaining !== null) budget.remaining--;
    } finally {await tx[Symbol.asyncDispose]();}
  }
}
