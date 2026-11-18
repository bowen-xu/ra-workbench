// Original reading_units/execute.rs. No full DTO is read inside T1; readback follows confirmed commit.
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {toI64} from '@research-assistant/workbench-backend-sdk/integers';
import type {ReadingUnitRequestV1, ReadingUnitPreparationV1, ReadingUnitPlanV1, StructuredReadingUnit, StructuredReadingUnitDraft, ReadingUnitRulesV1} from '@research-assistant/workbench-backend-sdk/reading-units';
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {DatabaseGuard} from '../../data-interface/database.mts';
import {run as guarded} from '../../data-interface/guarded-transaction.mts';
import type {Connection} from '../../storage/connection.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
import {ReadingUnitResources} from './resources.mts';
import {ReadingUnitFailure as F} from './failure.mts';
import type {ReadingUnitResult} from './index.mts';
import * as data from './data.mts';
import {text, optional} from './data.mts';
export function checkPreparation(input: ReadingUnitRequestV1, outcome: ReadingUnitPreparationV1): void {let valid: boolean; if (outcome.status === 'rejected') valid = equal(input, outcome.input); else if (input.kind === 'list') valid = outcome.plan.kind === 'list' && input.projectId === outcome.plan.projectId && input.paperId === outcome.plan.paperId; else valid = outcome.plan.kind === 'save' && equal(input.draft, outcome.plan.draft); if (!valid) throw new F('preparation', {kind: 'binding'});}
export async function apply(guard: DatabaseGuard, r: ReadingUnitResources, outcome: ReadingUnitPreparationV1): Promise<ReadingUnitResult> {
  if (outcome.status === 'rejected') {const f = new F('validation', {kind: 'domain', diagnostic: outcome.reason}); if (outcome.input.kind === 'save') f.readingUnitId = outcome.input.draft.id; throw f;}
  const plan = outcome.plan; if (plan.kind === 'list') {let rows; try {rows = await r.read(guard.raw, 'list', [optional(plan.projectId), optional(plan.paperId)], 'all', ['String']);} catch (cause) {throw F.data('list', cause);} const ids = rows.rows.map(row => new data.Row(row).text()), units: StructuredReadingUnit[] = []; for (const id of ids) units.push(await data.unit(guard.raw, r, id)); return {kind: 'units', value: units};}
  const result = await guarded(guard, async db => {try {return {value: {Ok: {kind: 'unit', value: await save(db, r, plan)} as ReadingUnitResult} as const, unknown: false};} catch (cause) {if (!(cause instanceof F)) throw cause; cause.readingUnitId ??= plan.draft.id; return {value: {Err: cause} as const, unknown: cause.outcome === 'unknown'};}}); if ('Err' in result) throw result.Err; return result.Ok;
}
type SavePlan = Extract<ReadingUnitPlanV1, {kind: 'save'}>;
async function save(db: Connection, r: ReadingUnitResources, plan: SavePlan): Promise<StructuredReadingUnit> {
  const wasAutocommit = !db.inTransaction; try {await db.exec('BEGIN DEFERRED');} catch (cause) {const f = F.sql('begin', cause); if (wasAutocommit && db.inTransaction) f.outcome = 'unknown'; throw f;}
  let id: string; try {id = await mutate(db, r, plan.draft, plan.title, plan.body, plan.evidenceStance, plan.evidenceRationale, plan.rules);} catch (cause) {if (!(cause instanceof F)) throw cause; await settle(db, cause); throw cause;}
  try {await db.exec('COMMIT');} catch (cause) {const f = F.sql('commit', cause); f.readingUnitId = id; if (!db.inTransaction) f.outcome = 'unknown'; else await settle(db, f); throw f;}
  if (db.inTransaction) {const f = new F('commit', {kind: 'owner', diagnostic: 'READING_UNIT_TRANSACTION_UNSETTLED'}); f.outcome = 'unknown'; f.readingUnitId = id; throw f;}
  try {return await data.unit(db, r, id);} catch (cause) {if (!(cause instanceof F)) throw cause; cause.phase = 'postcommit-read'; cause.outcome = 'committed'; cause.readingUnitId = id; throw cause;}
}
async function mutate(tx: Connection, r: ReadingUnitResources, draft: StructuredReadingUnitDraft, title: string, body: string, stance: string, rationale: string, rules: ReadingUnitRulesV1): Promise<string> {
  let id: string, revision: bigint;
  if (draft.id !== null) {id = draft.id; const current = (await data.first(tx, r, 'current-revision', [text(id)], ['I64'])).integer(); if (draft.expectedRevision !== current) {const f = new F('current-revision', {kind: 'revisionConflict'}); f.currentRevision = current; throw f;} revision = toI64(current + 1n); try {await r.write(tx, 'update', [text(id), optional(draft.projectId), optional(draft.paperId), text(draft.unitKind), text(title), text(body), text(draft.epistemicRole), {kind: 'integer', value: revision}]);} catch (cause) {throw F.data('update', cause);}}
  else {if (rules.newExpectedRejection !== null) throw new F('current-revision', {kind: 'domain', diagnostic: rules.newExpectedRejection}); id = randomUUID(); try {await r.write(tx, 'insert', [text(id), optional(draft.projectId), optional(draft.paperId), text(draft.unitKind), text(title), text(body), text(draft.epistemicRole)]);} catch (cause) {const f = F.data('insert', cause); f.readingUnitId = id; throw f;} revision = rules.initialRevision;}
  try {
    const snapshot = {id, projectId: draft.projectId, paperId: draft.paperId, unitKind: draft.unitKind, title, body, provenanceKind: rules.provenanceKind, epistemicRole: draft.epistemicRole, revision}, revisionId = randomUUID(); let json: string; try {json = Buffer.from(encodeCanonicalJsonValue(snapshot)).toString();} catch {throw new F('revision', {kind: 'codec'});}
    try {await r.write(tx, 'revision', [text(revisionId), text(rules.objectKind), text(id), {kind: 'integer', value: revision}, text(json), text(rules.editorKind), text(rules.changeReason)]);} catch (cause) {throw F.data('revision', cause);}
    if (draft.anchorId !== null) {const evidenceId = randomUUID(); try {await r.write(tx, 'evidence-upsert', [text(evidenceId), text(id), text(draft.anchorId), text(stance), text(rationale)]);} catch (cause) {throw F.data('evidence-upsert', cause);}}
  } catch (cause) {if (!(cause instanceof F)) throw cause; cause.readingUnitId = id; throw cause;} return id;
}
async function settle(db: Connection, failure: F): Promise<void> {let error: unknown = null; try {await db.exec('ROLLBACK');} catch (cause) {error = cause;} if (error === null && !db.inTransaction) failure.outcome = 'rolledBack'; else {failure.outcome = 'unknown'; failure.rollbackError = error === null ? SafeDatabaseError.invariant('reading_unit_transaction_unsettled', 'rollback') : SafeDatabaseError.sql('rollback', error);}}
