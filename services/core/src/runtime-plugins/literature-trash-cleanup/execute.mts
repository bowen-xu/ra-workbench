// Original trash_cleanup/execute.rs; all expired IDs are captured before any per-item Deferred transaction.
import type {DataRows} from '@research-assistant/workbench-backend-sdk/data';
import type {DatabaseGuard} from '../../data-interface/database.mts';
import {run as guarded} from '../../data-interface/guarded-transaction.mts';
import type {Connection} from '../../storage/connection.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
import {notifyDeleteListeners} from '../../plugin-data/delete-notifications.mts';
import {PluginDataError as DeleteNotifyError} from '../../plugin-data/errors.mts';
import {TrashCleanupFailure, ProblemFailure, type TrashCleanupProblem as Problem} from './outcome.mts';
import type {CheckedCleanupPlan} from './plan.mts';
import type {TrashCleanupResources as Resources} from './resources.mts';
import {remove} from './execute/cleanup.mts';
interface DeletionStats {scheduledContentCount: bigint; estimatedReclaimableBytes: bigint; retainedSharedContentCount: bigint; cleanupWarnings: string[]}
export class StageProblem extends Error {constructor(readonly phase: string, readonly problem: Problem) {super('trash_cleanup_stage');}}
export async function at<T>(phase: string, operation: () => Promise<T>): Promise<T> {try {return await operation();} catch (cause) {if (!(cause instanceof ProblemFailure)) throw cause; throw new StageProblem(phase, cause.problem);}}
export async function purge(guard: DatabaseGuard, resources: Resources, plan: CheckedCleanupPlan): Promise<string[]> {
  const result = await guarded(guard, async db => {try {return {value: {Ok: await purgeIn(db, resources, plan)} as const, unknown: false};} catch (cause) {if (!(cause instanceof TrashCleanupFailure)) throw cause; return {value: {Err: cause} as const, unknown: cause.outcome.state === 'unknown'};}}); if ('Err' in result) throw result.Err; return result.Ok;
}
async function purgeIn(db: Connection, resources: Resources, plan: CheckedCleanupPlan): Promise<string[]> {
  let rows; try {rows = await resources.read(db, 'expired-ids', [], 'all', ['String']);} catch (cause) {if (!(cause instanceof ProblemFailure)) throw cause; throw new TrashCleanupFailure('expired-ids', cause.problem, {state: 'notStarted'});}
  const ids = rows.rows.map(row => {if (row.length !== 1 || row[0]?.kind !== 'text') throw new TrashCleanupFailure('expired-ids', {kind: 'binding'}, {state: 'notStarted'}); return row[0].value;});
  const committed: string[] = [], warnings: string[] = [];
  for (const item of ids) {try {const stats = await deleteOne(db, resources, plan, item); committed.push(item); warnings.push(...stats.cleanupWarnings);} catch (cause) {if (!(cause instanceof TrashCleanupFailure)) throw cause; cause.itemId = item; cause.committedItemIds = committed; throw cause;}} return warnings;
}
async function deleteOne(db: Connection, resources: Resources, plan: CheckedCleanupPlan, item: string): Promise<DeletionStats> {
  let shared: bigint; try {shared = await impact(db, resources, item);} catch (cause) {if (!(cause instanceof ProblemFailure)) throw cause; throw new TrashCleanupFailure('impact', cause.problem, {state: 'notStarted'});}
  const wasAutocommit = !db.inTransaction; try {await db.exec('BEGIN DEFERRED');} catch (cause) {throw new TrashCleanupFailure('begin', {kind: 'database', diagnostic: SafeDatabaseError.sql('begin', cause)}, {state: wasAutocommit && db.inTransaction ? 'unknown' : 'notStarted'});}
  let stats: DeletionStats; try {stats = await steps(db, resources, plan, item, shared);} catch (cause) {if (!(cause instanceof StageProblem)) throw cause; throw await failed(db, cause.phase, cause.problem);}
  try {await db.exec('COMMIT');} catch (cause) {const problem: Problem = {kind: 'database', diagnostic: SafeDatabaseError.sql('commit', cause)}; if (!db.inTransaction) throw new TrashCleanupFailure('commit', problem, {state: 'unknown'}); throw await failed(db, 'commit', problem);}
  if (db.inTransaction) throw new TrashCleanupFailure('commit', {kind: 'owner', diagnostic: 'connection_unsettled'}, {state: 'unknown'}); return stats;
}
async function impact(db: Connection, resources: Resources, item: string): Promise<bigint> {
  const exists = await resources.read(db, 'item-exists', text(item), 'firstRequired', ['Bool']); if (integer(exists, 0, 0) === 0n) throw new ProblemFailure({kind: 'notFound'});
  const rows = await resources.read(db, 'deletion-impact', text(item), 'firstRequired', ['U64', 'U64', 'U64', 'U64', 'U64', 'U64']), values: bigint[] = [];
  for (let index = 0; index < 6; index++) {const value = integer(rows, 0, index); if (value < 0n || value > 18446744073709551615n) throw new ProblemFailure({kind: 'binding'}); values.push(value);} const result=values[5]; if(result===undefined)throw new ProblemFailure({kind:'binding'}); return result;
}
async function steps(tx: Connection, resources: Resources, plan: CheckedCleanupPlan, item: string, retainedSharedContentCount: bigint): Promise<DeletionStats> {
  const raw = await at('content-objects', () => resources.read(tx, 'content-objects', text(item), 'all', ['String', 'I64']));
  const contents = raw.rows.map(row => {if (row.length !== 2 || row[0]?.kind !== 'text' || row[1]?.kind !== 'integer') throw new StageProblem('content-objects', {kind: 'binding'}); return [row[0].value, row[1].value] as const;});
  await remove(tx, resources, plan, item); await at('fts-delete', () => resources.write(tx, 'fts-delete', text(item)));
  const affected = await at('item-delete', () => resources.write(tx, 'item-delete', text(item))); if (affected === 0n) throw new StageProblem('item-delete', {kind: 'notFound'});
  try {await notifyDeleteListeners(tx, 'source.item', item);}
  catch (cause) {throw new StageProblem('delete-notify', {kind: 'owner', diagnostic: cause instanceof DeleteNotifyError ? cause.code : 'plugin_data_delete_notification_failed'});}
  const stats: DeletionStats = {scheduledContentCount: 0n, estimatedReclaimableBytes: 0n, retainedSharedContentCount, cleanupWarnings: []};
  for (const [hash, size] of contents) {
    const rows = await at('gc-scheduled', () => resources.read(tx, 'gc-scheduled', text(hash), 'firstRequired', ['Bool'])); let scheduled;
    try {scheduled = integer(rows, 0, 0);} catch (cause) {if (!(cause instanceof ProblemFailure)) throw cause; throw new StageProblem('gc-scheduled', cause.problem);}
    if (scheduled !== 0n) {stats.scheduledContentCount++; const total = stats.estimatedReclaimableBytes + size; stats.estimatedReclaimableBytes = total < -9223372036854775808n ? -9223372036854775808n : total > 9223372036854775807n ? 9223372036854775807n : total;}
  }
  await at('orphan-creators', () => resources.write(tx, 'orphan-creators-delete', [])); await at('orphan-tags', () => resources.write(tx, 'orphan-tags-delete', [])); await at('finish', () => resources.write(tx, 'finish', text(item))); return stats;
}
async function failed(db: Connection, phase: string, problem: Problem): Promise<TrashCleanupFailure> {
  let rollback: SafeDatabaseError | null = null; try {await db.exec('ROLLBACK'); if (db.inTransaction) rollback = SafeDatabaseError.invariant('trash_cleanup_transaction_unsettled', 'rollback');} catch (cause) {rollback = SafeDatabaseError.sql('rollback', cause);}
  const failure = new TrashCleanupFailure(phase, problem, {state: rollback === null ? 'rolledBack' : 'unknown'}); failure.rollbackError = rollback; return failure;
}
export function text(value: string) {return [{kind: 'text' as const, value}];}
function integer(rows: DataRows, row: number, column: number): bigint {const value = rows.rows[row]?.[column]; if (value?.kind !== 'integer') throw new ProblemFailure({kind: 'binding'}); return value.value;}
