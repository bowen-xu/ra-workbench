import type {BindValue} from '@appthreat/sqlite3';
import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original confirmation.rs. Selected rules qualify fields; Core owns original SQL and revision history.
import {randomUUID} from 'node:crypto';
import {rustTrim} from '@research-assistant/agent-core/primitives';
import {encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {JsonOption} from '@research-assistant/workbench-backend-sdk/serde';
import type {SerdeResult} from '@research-assistant/workbench-backend-sdk/serde';
import {toI64} from '@research-assistant/workbench-backend-sdk/integers';
import type {UnitInputV1, UnitDecisionV1, UnitProblemV1, RestoredEvidenceV1} from '@research-assistant/workbench-backend-sdk/paper-confirmation/unit';
import {KnowledgeError} from '../../ai/knowledge-contracts.mts';
import {AiError} from '../../ai/error.mts';
import {Flow} from '../../ai/structured-resource-validation/flow.mts';
import type {Connection} from '../../storage/connection.mts';
import {ConfirmationUnitSql} from './confirmation/resources.mts';
export {ConfirmationUnitSql}; export {ConfirmationAnchorSql} from './confirmation/anchors.mts';
export interface AiConfirmedReadingUnitDraft {templateField: readonly [string, string] | null; projectId: string | null; paperId: string; unitKind: string; title: string; body: string; provenanceKind: string; epistemicRole: string; anchorIds: readonly string[]; candidateId: string; candidateRevision: bigint}
export interface AiReadingUnitConfirmation {readingUnitId: string; appliedRevision: bigint; previousSnapshot: JsonOption}
export interface AiReadingUnitUndoDraft {readingUnitId: string; expectedRevision: bigint; previousSnapshot: JsonOption; confirmationBatchId: string}
type Policy = (input: UnitInputV1) => UnitDecisionV1 | Promise<UnitDecisionV1>;
function problem(error: UnitProblemV1): KnowledgeError {if (error.kind === 'invalidInput') return new KnowledgeError('InvalidInput', error.message); if (error.kind === 'notFound') return new KnowledgeError('NotFound'); return new KnowledgeError('RevisionConflict', error.currentRevision);}
function mismatch(): KnowledgeError {return new KnowledgeError('InvalidInput', '字段确认阅读单元结果种类不匹配');}
export async function confirm<P>(sql: ConfirmationUnitSql, tx: Connection, draft: AiConfirmedReadingUnitDraft, policy: Policy): Promise<AiReadingUnitConfirmation> {
  try {const decision = await policy({kind: 'validate', title: draft.title, body: draft.body, unitKind: draft.unitKind, provenanceKind: draft.provenanceKind, epistemicRole: draft.epistemicRole, anchorCount: BigInt(draft.anchorIds.length)}); if (decision.kind !== 'validated') throw mismatch(); if (decision.rejection !== null) throw problem(decision.rejection);
    const existing = draft.templateField === null ? await optional(tx, sql.ordinary_lookup, [draft.paperId, draft.unitKind, draft.projectId], row => text(row, 0)) : await optional(tx, sql.template_lookup, [draft.paperId, draft.templateField[0], draft.templateField[1]], row => text(row, 0));
    if (existing === null) {let applied; try {applied = await sql.acceptance.apply(tx, {projectId: draft.projectId, paperId: draft.paperId, unitKind: draft.unitKind, title: draft.title, body: draft.body, provenanceKind: draft.provenanceKind, epistemicRole: draft.epistemicRole, anchorIds: [...draft.anchorIds], candidateId: draft.candidateId, candidateRevision: draft.candidateRevision}, () => { /* Original combined confirmation already proves both acceptance checks. */ });} catch (cause) {if (!(cause instanceof AiError) || cause.kind !== 'Database') throw new Error('qualified acceptance only executes fixed SQL'); throw new KnowledgeError('Database', cause.databaseError);}
      const [id, revision] = applied; if (draft.templateField !== null) await write(tx, sql.template_link, [id, draft.templateField[0], draft.templateField[1]]); return {readingUnitId: id, appliedRevision: revision, previousSnapshot: null};
    }
    const previous = await readingUnitSnapshot(sql, tx, existing), value = object(previous).revision; if (typeof value !== 'bigint' || value < -9223372036854775808n || value > 9223372036854775807n) throw new KnowledgeError('InvalidInput', '阅读单元历史快照无效'); const next = toI64(value + 1n);
    await write(tx, sql.update, [existing, draft.projectId, draft.paperId, draft.unitKind, rustTrim(draft.title), rustTrim(draft.body), draft.provenanceKind, draft.epistemicRole, next, value]);
    await replaceEvidenceLinks(sql, tx, existing, draft.anchorIds, `AI candidate ${draft.candidateId} revision ${draft.candidateRevision} field confirmed by human`);
    const snapshot = {id: existing, projectId: draft.projectId, paperId: draft.paperId, unitKind: draft.unitKind, title: rustTrim(draft.title), body: rustTrim(draft.body), provenanceKind: draft.provenanceKind, epistemicRole: draft.epistemicRole, revision: next, acceptedFrom: {candidateId: draft.candidateId, candidateRevision: draft.candidateRevision}};
    await saveRevision(sql, tx, 'reading_unit', existing, next, snapshot, 'ai_review', 'accepted_ai_candidate_field'); return {readingUnitId: existing, appliedRevision: next, previousSnapshot: {some: previous}};
  } catch (cause) {if (cause instanceof KnowledgeError) throw Flow.fromKnowledge<P>(cause); throw cause;}
}
export async function undo<P>(sql: ConfirmationUnitSql, tx: Connection, draft: AiReadingUnitUndoDraft, policy: Policy): Promise<bigint> {
  try {const current = await optional(tx, sql.current_revision, [draft.readingUnitId], row => integer(row, 0)), decision = await policy({kind: 'revision', previousSnapshot: structuredClone(draft.previousSnapshot), currentRevision: current, expectedRevision: draft.expectedRevision}); if (decision.kind !== 'revision') throw mismatch(); if ('Err' in decision.result) throw problem(decision.result.Err); const next = decision.result.Ok, expected = draft.expectedRevision;
    if (draft.previousSnapshot === null) {await write(tx, sql.revert, [draft.readingUnitId, next, expected]); await saveRevision(sql, tx, 'reading_unit', draft.readingUnitId, next, {id: draft.readingUnitId, revision: next, reverted: true, confirmationBatchId: draft.confirmationBatchId}, 'human', 'undo_ai_confirmation_created_unit');}
    else {const snapshot = draft.previousSnapshot.some, restored = await policy({kind: 'restore', snapshot: structuredClone(snapshot)}); if (restored.kind !== 'restore') throw mismatch(); if ('Err' in restored.header) throw problem(restored.header.Err); const value = restored.header.Ok; await write(tx, sql.restore, [draft.readingUnitId, value.projectId, value.paperId, value.unitKind, value.title, value.body, value.provenanceKind, value.epistemicRole, next, expected]); await restoreEvidenceLinks(sql, tx, draft.readingUnitId, restored.links); const retained = structuredClone(snapshot), body = object(retained); body.revision = next; body.restoredFromConfirmationBatchId = draft.confirmationBatchId; await saveRevision(sql, tx, 'reading_unit', draft.readingUnitId, next, retained, 'human', 'undo_ai_confirmation_restore_revision');}
    return next;
  } catch (cause) {if (cause instanceof KnowledgeError) throw Flow.fromKnowledge<P>(cause); throw cause;}
}
async function readingUnitSnapshot(sql: ConfirmationUnitSql, db: Connection, id: string): Promise<JsonValue> {
  const snapshot = await optional(db, sql.snapshot, [id], row => ({id, projectId: optionalText(row, 0), paperId: optionalText(row, 1), unitKind: text(row, 2), title: text(row, 3), body: text(row, 4), provenanceKind: text(row, 5), epistemicRole: text(row, 6), revision: integer(row, 7), evidenceLinks: [] as JsonValue[]})); if (snapshot === null) throw new KnowledgeError('NotFound'); const links = await query(db, sql.snapshot_evidence, [id], row => ({anchorId: text(row, 0), stance: text(row, 1), rationale: text(row, 2)})); snapshot.evidenceLinks = links; return snapshot;
}
async function replaceEvidenceLinks(sql: ConfirmationUnitSql, tx: Connection, id: string, anchors: readonly string[], rationale: string): Promise<void> {await write(tx, sql.evidence_delete, [id]); for (const anchor of anchors) await write(tx, sql.evidence_insert, [randomUUID(), id, anchor, rationale]);}
async function restoreEvidenceLinks(sql: ConfirmationUnitSql, tx: Connection, id: string, result: SerdeResult<readonly SerdeResult<RestoredEvidenceV1, UnitProblemV1>[], UnitProblemV1>): Promise<void> {await write(tx, sql.evidence_delete, [id]); if ('Err' in result) throw problem(result.Err); for (const entry of result.Ok) {if ('Err' in entry) throw problem(entry.Err); const link = entry.Ok; await write(tx, sql.evidence_restore, [randomUUID(), id, link.anchorId, link.stance, link.rationale]);}}
async function saveRevision(sql: ConfirmationUnitSql, db: Connection, kind: string, id: string, revision: bigint, snapshot: JsonValue, editor: string, reason: string): Promise<void> {const revisionId = randomUUID(); let json; try {json = Buffer.from(encodeCanonicalJsonValue(snapshot)).toString();} catch (cause) {throw new KnowledgeError('InvalidInput', String(cause));} await write(db, sql.revision_insert, [revisionId, kind, id, revision, json, editor, reason]);}
type Row = readonly unknown[];
function text(row: Row, index: number): string {if (typeof row[index] !== 'string') throw new KnowledgeError('Database', new Error(`InvalidColumnType(${index},Text)`)); return row[index];}
function optionalText(row: Row, index: number): string | null {return row[index] === null ? null : text(row, index);}
function integer(row: Row, index: number): bigint {const value = row[index]; if (typeof value === 'bigint') return value; if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value); throw new KnowledgeError('Database', new Error(`InvalidColumnType(${index},Integer)`));}
async function query<T>(db: Connection, sql: string, args: readonly BindValue[], decode: (row: Row) => T, first = false): Promise<T[]> {const mode = db.integerMode; db.configure('integerMode', 'bigint'); let statement; try {statement = await db.prepare(sql.replace(/\n+$/u, '')); await statement.bind([...args]); const values: T[] = []; for (;;) {const row = await statement.get({rowMode: 'array'}); if (row === undefined) break; values.push(decode(row)); if (first) break;} return values;} catch (cause) {if (cause instanceof KnowledgeError) throw cause; throw new KnowledgeError('Database', cause);} finally {try {if (statement !== undefined) await statement.finalize().catch(() => {});} finally {db.configure('integerMode', mode);}}}
async function optional<T>(db: Connection, sql: string, args: readonly BindValue[], decode: (row: Row) => T): Promise<T | null> {return (await query(db, sql, args, decode, true))[0] ?? null;}
async function write(db: Connection, sql: string, args: readonly BindValue[]): Promise<void> {try {await db.run(sql.replace(/\n+$/u, ''), [...args]);} catch (cause) {throw new KnowledgeError('Database', cause);}}
function object(value: JsonValue): Record<string, JsonValue> {if (!isJsonObject(value)) throw new Error('original JSON Value object indexing requires an object'); return value;}
