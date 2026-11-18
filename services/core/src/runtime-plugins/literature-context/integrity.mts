// Original context/integrity.rs. Core-owned reference protection, including managed source references.
import type {Connection} from '../../storage/connection.mts';
import {PaperReadingFacts, ReadingSupportError} from '../../ai/reading-support.mts';
export class ProtectionError extends Error {constructor(readonly kind: 'Database' | 'Managed', readonly original: unknown) {super('snapshot protection ' + kind);}}
const SQL = "select exists(select 1 from ai_runs where context_snapshot_id=?1)\n             or exists(select 1 from agent_paper_submission_scopes where paper_context_snapshot_id=?1)\n             or exists(select 1 from paper_analysis_workflows where context_snapshot_id=?1)\n             or exists(select 1 from agent_paper_analysis_bindings where context_snapshot_id=?1)";
export async function snapshotIsProtected(db: Connection, snapshot: string): Promise<boolean> {
  let row; try {row = await db.get(SQL, snapshot); if (row === undefined) throw new Error('query_returned_no_rows');} catch (cause) {throw new ProtectionError('Database', cause);}
  const value = Object.values(row)[0]; if (typeof value !== 'bigint' && typeof value !== 'number') throw new ProtectionError('Database', new Error('invalid_column_type')); if (value !== 0n && value !== 0) return true;
  try {return await new PaperReadingFacts(db).managedSnapshotReferences(snapshot);} catch (cause) {if (!(cause instanceof ReadingSupportError)) throw cause; throw new ProtectionError('Managed', cause);}
}
