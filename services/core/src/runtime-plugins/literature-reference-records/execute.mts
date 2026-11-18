// Original reference_records/execute.rs. Relation reads, Deferred writes and postcommit readback keep original positions.
import {randomUUID} from 'node:crypto';
import {toI64} from '@research-assistant/workbench-backend-sdk/integers';
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {ReferenceRecord, ReferenceRecordPlanV1} from '@research-assistant/workbench-backend-sdk/reference-records';
import type {Connection} from '../../storage/connection.mts';
import type {DatabaseGuard} from '../../data-interface/database.mts';
import {run as guarded} from '../../data-interface/guarded-transaction.mts';
import {ReferenceFailure, ReferenceProgress} from './outcome.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
import type {ReferenceResources} from './resources.mts';
import * as data from './data.mts';
import {text, optionalText} from './data.mts';
export async function save(guard: DatabaseGuard, resources: ReferenceResources, plan: ReferenceRecordPlanV1): Promise<ReferenceRecord> {
  const result = await guarded(guard, async db => {try {return {value: {Ok: await run(db, resources, plan)} as const, unknown: false};} catch (cause) {if (!(cause instanceof ReferenceFailure)) throw cause; return {value: {Err: cause} as const, unknown: cause.progress.outcome === 'unknown'};}}); if ('Err' in result) throw result.Err; return result.Ok;
}
async function run(db: Connection, resources: ReferenceResources, plan: ReferenceRecordPlanV1): Promise<ReferenceRecord> {
  const progress = new ReferenceProgress('source-anchor'); progress.recordId = plan.draft.id; await relations(db, resources, plan, progress); progress.phase = 'begin'; const wasAutocommit = !db.inTransaction;
  try {await db.exec('BEGIN DEFERRED');} catch (cause) {if (wasAutocommit && db.inTransaction) progress.outcome = 'unknown'; throw progress.database(cause);}
  try {await mutate(db, resources, plan, progress);} catch (cause) {if (!(cause instanceof ReferenceFailure)) throw cause; await settleFailed(db, cause); throw cause;}
  progress.phase = 'commit'; try {await db.exec('COMMIT');} catch (cause) {const failure = progress.database(cause); if (!db.inTransaction) failure.progress.outcome = 'unknown'; else await settleFailed(db, failure); throw failure;}
  if (db.inTransaction) {progress.outcome = 'unknown'; throw progress.failure({kind: 'owner', diagnostic: 'REFERENCE_TRANSACTION_UNSETTLED'});} progress.outcome = 'committed'; progress.phase = 'readback'; const id = progress.recordId; if (id === null) throw progress.failure({kind: 'binding'}); return data.record(db, resources, id, progress);
}
async function relations(db: Connection, resources: ReferenceResources, plan: ReferenceRecordPlanV1, progress: ReferenceProgress): Promise<void> {
  const draft = plan.draft; if (!await data.belongs(db, resources, draft.sourceAnchorId, draft.citingPaperId, progress)) throw progress.failure({kind: 'domain', diagnostic: 'anchorOwnership'});
  if (draft.usageAnchorId !== null) {const p = progress.at('usage-anchor'); if (!await data.belongs(db, resources, draft.usageAnchorId, draft.citingPaperId, p)) throw p.failure({kind: 'domain', diagnostic: 'anchorOwnership'});}
  if (draft.matchedItemId !== null) {const p = progress.at('matched-item'); if (!await data.matchedExists(db, resources, draft.matchedItemId, p)) throw p.failure({kind: 'domain', diagnostic: 'matchedItemMissing'});}
}
async function mutate(tx: Connection, resources: ReferenceResources, plan: ReferenceRecordPlanV1, progress: ReferenceProgress): Promise<void> {
  const draft = plan.draft; let id: string, revision: bigint;
  if (draft.id === null) {
    progress.phase = 'revision'; if (draft.expectedRevision !== null) throw progress.failure({kind: 'domain', diagnostic: 'newExpectedRevision'}); id = randomUUID(); progress.recordId = id; progress.phase = 'statement'; try {await resources.write(tx, 'insert', values(plan, id));} catch (cause) {throw progress.data(cause);} revision = 1n;
  } else {
    id = draft.id; progress.phase = 'header'; let rows; try {rows = await resources.read(tx, 'header', [text(id)], 'firstOptional', ['I64', 'String', 'String']);} catch (cause) {throw progress.data(cause);} const row = rows.rows[0]; if (row === undefined) throw progress.failure({kind: 'missing'}); if (row.length !== 3 || row[0]?.kind !== 'integer' || row[1]?.kind !== 'text' || row[2]?.kind !== 'text') throw progress.data(resources.shapeError('header')); const current = row[0].value;
    progress.phase = 'identity'; if (draft.citingPaperId !== row[1].value || draft.sourceAnchorId !== row[2].value) throw progress.failure({kind: 'domain', diagnostic: 'immutableOwner'}); progress.phase = 'revision'; if (draft.expectedRevision !== current) {progress.currentRevision = current; throw progress.failure({kind: 'revisionConflict'});}
    // Preserve the original signed i64 boundary and guarded panic category.
    revision = toI64(current + 1n); const args = values(plan, id); args.push({kind: 'integer', value: revision}, {kind: 'integer', value: current}); progress.phase = 'statement'; let changed;
    try {changed = await resources.write(tx, 'update', args);} catch (cause) {throw progress.data(cause);} if (changed !== 1n) {progress.currentRevision = current; throw progress.failure({kind: 'revisionConflict'});}
  }
  progress.phase = 'history'; try {await resources.write(tx, 'revision', [text(randomUUID()), text(id), {kind: 'integer', value: revision}, text(plan.snapshotJson), text(plan.changeReason)]);} catch (cause) {throw progress.data(cause);}
}
function values(plan: ReferenceRecordPlanV1, id: string): DataValue[] {const d = plan.draft; return [text(id), text(d.citingPaperId), text(d.sourceAnchorId), text(plan.rawText), text(plan.fieldsJson), text(d.parseState), text(d.identityState), optionalText(d.matchedItemId), text(d.semanticState), optionalText(d.usageKind), text(plan.usageSummary), optionalText(d.usageAnchorId)];}
async function settleFailed(db: Connection, failure: ReferenceFailure): Promise<void> {let rollback: unknown = null; try {await db.exec('ROLLBACK');} catch (cause) {rollback = cause;} if (rollback === null && !db.inTransaction) failure.progress.outcome = 'rolledBack'; else {failure.progress.outcome = 'unknown'; failure.rollbackError = rollback === null ? SafeDatabaseError.invariant('reference_transaction_unsettled', 'rollback') : SafeDatabaseError.sql('rollback', rollback);}}
