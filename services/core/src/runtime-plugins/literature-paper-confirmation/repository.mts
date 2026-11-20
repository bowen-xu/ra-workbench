import type {BindValue} from '@appthreat/sqlite3';
// Original repository.rs. Original fixed paper statements and Deferred transaction owners.
import {randomUUID} from 'node:crypto';
import type {PaperConfirmationRequestV1} from '@research-assistant/workbench-backend-sdk/paper-confirmation';
import {ConfirmationFacts, type AiOverviewConfirmationBatch, type AiOverviewConfirmationResult, type AiPaperReviewConfirmationBatch, type AiPaperReviewConfirmationDraft, type AiPaperReviewConfirmationResult} from '../../ai/confirmation-support.mts';
import {AiError} from '../../ai/error.mts';
import {Flow} from '../../ai/structured-resource-validation/flow.mts';
import type {Connection} from '../../storage/connection.mts';
import {OwnedTransaction, type Outcome} from '../../hbs-storage/boundary.mts';
import {mismatch, type ConfirmationPolicy, type ConfirmationState, type ConfirmationResult} from './index.mts';
import type {ConfirmationResources} from './resources.mts';
import * as overview from './overview.mts';
import * as undo from './undo.mts';
import * as paper from './paper.mts';
import * as settlement from './settlement.mts';
export interface PendingMetadataUndo {id: string; fieldName: string; previousConfirmedByUser: boolean; appliedUpdatedAt: string;}
export class ConfirmationRepository<P> {
  constructor(readonly connection: Connection, readonly resources: ConfirmationResources, readonly policy: ConfirmationPolicy<P>) {}
  facts(): ConfirmationFacts {return new ConfirmationFacts(this.connection);}
  async execute(request: PaperConfirmationRequestV1, state: ConfirmationState): Promise<ConfirmationResult> {
    try {switch (request.kind) {
      case 'confirmOverview': return {kind: 'overview', value: await overview.confirm(this, request.draft)};
      case 'undoOverview': return {kind: 'overview', value: await undo.undo(this, request.draft)};
      case 'confirmPaper': return {kind: 'paper', value: await paper.confirm(this, request.draft, state)};
      case 'undoPaper': return {kind: 'paper', value: await paper.undo(this, request.draft, state)};
    }} catch (cause) {throw intoFlow<P>(cause);}
  }
  async overviewResult(candidate: string, batch: string): Promise<AiOverviewConfirmationResult> {return {candidate: await this.facts().candidate(candidate), batch: await this.facts().batch(batch)};}
  async commitFields(plan: overview.Plan): Promise<AiOverviewConfirmationResult> {await this.transaction(plan.batchId, tx => overview.apply(tx, this.resources, this.policy, plan)); try {return await this.overviewResult(plan.candidate.id, plan.batchId);} catch (cause) {throw Flow.original(cause as AiError);}}
  async commitUndo(batch: AiOverviewConfirmationBatch, key: string): Promise<AiOverviewConfirmationResult> {await this.transaction(batch.id, tx => undo.apply(tx, this.resources, this.policy, batch, key)); try {return await this.overviewResult(batch.candidateId, batch.id);} catch (cause) {throw Flow.original(cause as AiError);}}
  async resetField(batch: string, field: string, key: string): Promise<AiOverviewConfirmationResult> {const candidate = await this.transaction(batch, tx => undo.applyReset(tx, this.policy, batch, field, key)); try {return await this.overviewResult(candidate, batch);} catch (cause) {throw Flow.original(cause as AiError);}}
  private async transaction<T>(batch: string, action: (tx: Connection) => Promise<T>): Promise<T> {
    let tx; try {tx = await OwnedTransaction.begin(this.connection);} catch (cause) {throw Flow.fromAiError<P>(AiError.fromDatabase(cause as Error));}
    try {
      let result: Outcome<T, Flow<AiError, P>>; try {result = {ok: true, value: await action(tx.connection)};} catch (cause) {result = {ok: false, error: intoFlow<P>(cause)};}
      return settlement.finish(this.connection, await settlement.settle(tx, result, this.policy.explicitSettlement()), this.policy.explicitSettlement(), batch);
    } finally {await tx[Symbol.asyncDispose]();}
  }
  async confirmMetadataField(batchId: string, paperId: string, fieldName: string): Promise<void> {
    try {
      if (await required(this.connection, this.resources.metadata_receipt_exists, [batchId, fieldName], row => boolean(row, 0))) return;
      const source = await optional(this.connection, this.resources.metadata_source, [paperId, fieldName], row => [boolean(row, 0), text(row, 1)] as const);
      const decision = this.policy.decide({kind: 'metadataSource', fieldName, source: source === null ? null : [...source]});
      if (decision.kind !== 'metadataSource') throw mismatch<P>(); if (!decision.apply) return; if (source === null) throw new AiError('TemporaryUnavailable');
      const [previousConfirmed, previousUpdatedAt] = source;
      await this.transaction(batchId, async tx => {
        const appliedUpdatedAt = await required(tx, this.resources.metadata_clock, [], row => text(row, 0));
        const changed = await write(tx, this.resources.metadata_confirm, [paperId, fieldName, previousUpdatedAt, appliedUpdatedAt]);
        if (changed !== 1n) throw new AiError('InvalidInput', '字段已被其他操作修改，请重新载入');
        await write(tx, this.resources.metadata_receipt_insert, [randomUUID(), batchId, fieldName, previousConfirmed, previousUpdatedAt, appliedUpdatedAt]);
      });
    } catch (cause) {throw intoFlow<P>(cause);}
  }
  loadPendingMetadataUndo(batchId: string): Promise<PendingMetadataUndo[]> {return query(this.connection, this.resources.metadata_pending_undo, [batchId], row => ({id: text(row, 0), fieldName: text(row, 1), previousConfirmedByUser: boolean(row, 2), appliedUpdatedAt: text(row, 3)}));}
  undoMetadataField(batch: AiPaperReviewConfirmationBatch, confirmation: PendingMetadataUndo): Promise<void> {
    return this.transaction(batch.id, async tx => {
      const changed = await write(tx, this.resources.metadata_restore, [batch.paperId, confirmation.fieldName, confirmation.appliedUpdatedAt, confirmation.previousConfirmedByUser]);
      if (changed !== 1n) throw new AiError('InvalidInput', '字段确认后已被修改，拒绝覆盖新版本');
      await write(tx, this.resources.metadata_undo_insert, [randomUUID(), confirmation.id, `paper-review-metadata-undo:${batch.id}:${confirmation.id}`]);
    });
  }
  async paperBatch(batchId: string): Promise<AiPaperReviewConfirmationBatch> {
    const batch = await optional(this.connection, this.resources.paper_batch, [batchId], row => {const undoneAt = optionalText(row, 5); return {id: text(row, 0), paperId: text(row, 1), projectId: optionalText(row, 2), idempotencyKey: text(row, 3), createdAt: text(row, 4), metadataConfirmations: [], overviewBatchIds: [], active: undoneAt === null, undoneAt};});
    if (batch === null) throw new AiError('InvalidInput', '找不到文献确认批次');
    const metadataConfirmations = await query(this.connection, this.resources.paper_batch_metadata, [batchId], row => {const undoneAt = optionalText(row, 3); return {id: text(row, 0), fieldName: text(row, 1), createdAt: text(row, 2), active: undoneAt === null, undoneAt};});
    const overviewBatchIds = await query(this.connection, this.resources.paper_batch_overviews, [batchId], row => text(row, 0));
    return {...batch, metadataConfirmations, overviewBatchIds};
  }
  paperBatchForKey(key: string): Promise<readonly [string, string, string] | null> {return optional(this.connection, this.resources.paper_batch_for_key, [key], row => [text(row, 0), text(row, 1), text(row, 2)] as const);}
  paperExists(paper: string): Promise<boolean> {return required(this.connection, this.resources.paper_exists, [paper], row => boolean(row, 0));}
  async insertPaperBatch(id: string, draft: AiPaperReviewConfirmationDraft, request: string): Promise<void> {await write(this.connection, this.resources.paper_batch_insert, [id, draft.paperId, draft.projectId, request, draft.idempotencyKey]);}
  paperUndoForKey(key: string): Promise<string | null> {return optional(this.connection, this.resources.paper_undo_for_key, [key], row => text(row, 0));}
  remainingMetadata(batch: string): Promise<bigint> {return required(this.connection, this.resources.paper_remaining_metadata, [batch], row => integer(row, 0));}
  remainingOverviews(batch: string): Promise<bigint> {return required(this.connection, this.resources.paper_remaining_overviews, [batch], row => integer(row, 0));}
  async appendPaperUndo(id: string, batch: string, key: string): Promise<void> {await write(this.connection, this.resources.paper_undo_insert, [id, batch, key]);}
  async linkOverview(batch: string, overview: string): Promise<void> {await write(this.connection, this.resources.paper_overview_link, [batch, overview]);}
  async paperResult(id: string, moduleFailures: string[]): Promise<AiPaperReviewConfirmationResult> {
    const batch = await this.paperBatch(id), ids = await query(this.connection, this.resources.paper_candidate_ids, [id], row => text(row, 0)), candidates = [];
    for (const id of ids) candidates.push(await this.facts().candidate(id));
    return {batch, candidates, moduleFailures};
  }
}
export function intoFlow<P>(cause: unknown): Flow<AiError, P> {if (cause instanceof Flow) return cause; if (cause instanceof AiError) return Flow.fromAiError<P>(cause); throw cause;}
type Row = readonly unknown[];
function text(row: Row, index: number): string {if (typeof row[index] !== 'string') throw AiError.fromDatabase(new Error(`InvalidColumnType(${index},Text)`)); return row[index];}
function optionalText(row: Row, index: number): string | null {return row[index] === null ? null : text(row, index);}
function integer(row: Row, index: number): bigint {const value = row[index]; if (typeof value === 'bigint') return value; if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value); throw AiError.fromDatabase(new Error(`InvalidColumnType(${index},Integer)`));}
function boolean(row: Row, index: number): boolean {return integer(row, index) !== 0n;}
async function query<T>(db: Connection, sql: string, args: readonly BindValue[], decode: (row: Row) => T, first = false): Promise<T[]> {
  const mode = db.integerMode; db.configure('integerMode', 'bigint'); let statement;
  try {statement = await db.prepare(sql.replace(/\n+$/u, '')); await statement.bind(args.map(value => typeof value === 'boolean' ? value ? 1 : 0 : value)); const values: T[] = []; for (;;) {const row = await statement.get({rowMode: 'array'}); if (row === undefined) return values; if (!Array.isArray(row)) throw new Error('InvalidColumnType'); values.push(decode(row)); if (first) return values;}}
  catch (cause) {if (cause instanceof AiError) throw cause; throw AiError.fromDatabase(cause as Error);}
  finally {try {if (statement !== undefined) await statement.finalize().catch(() => {});} finally {db.configure('integerMode', mode);}}
}
async function optional<T>(db: Connection, sql: string, args: readonly BindValue[], decode: (row: Row) => T): Promise<T | null> {return (await query(db, sql, args, decode, true))[0] ?? null;}
async function required<T>(db: Connection, sql: string, args: readonly BindValue[], decode: (row: Row) => T): Promise<T> {const rows = await query(db, sql, args, decode, true); if (rows.length === 0) throw AiError.fromDatabase(new Error('QueryReturnedNoRows')); return rows[0]!;}
async function write(db: Connection, sql: string, args: readonly BindValue[]): Promise<bigint> {try {const result = await db.run(sql.replace(/\n+$/u, ''), args.map(value => typeof value === 'boolean' ? value ? 1 : 0 : value)); return BigInt(result.changes);} catch (cause) {throw AiError.fromDatabase(cause as Error);}}
