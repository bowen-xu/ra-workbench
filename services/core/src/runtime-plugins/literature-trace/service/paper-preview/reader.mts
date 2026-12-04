// Original paper_preview/reader.rs. Replay the original prefix in each settled transaction.
import {isDeepStrictEqual as equal} from 'node:util';
import type {PaperContextPreviewDecisionV1 as Decision, PaperContextPreview, PaperContextRequest, PaperContextError} from '@research-assistant/workbench-backend-sdk/paper-context-preview';
import {Flow, Failure, FailureCause, type DecisionOrigin} from '../../../../ai/structured-resource-validation/flow.mts';
import type {Connection} from '../../../../storage/connection.mts';
import type {AppStore} from '../../../../storage/app-store.mts';
import * as readingSources from '../../../../agent/reading-sources.mts';
import {runMut as guarded} from '../../../../data-interface/guarded-transaction.mts';
import {BoundaryError, BoundaryFailure, OwnedTransaction, settleWith, confirmWith} from '../../../../hbs-storage/boundary.mts';
import {PreviewResources, type PreviewCapture} from '../../../literature-context/preview.mts';
import {OwnedTask} from '../../../native/owned-task.mts';
import {Error} from './failure.mts';
import {type Operation, type Output, type Step} from '../paper-preview.mts';
interface Decided {capture: PreviewCapture; decision: Decision; origin: DecisionOrigin}
/** Reads the frozen snapshot of an item through the host's ordered decisions. A decision
 * the host has not made yet is the need that releases the transaction until it has. */
export class Reader {
  resources: PreviewResources | null = null; private readonly decisions: Decided[] = []; sourceCapture: readingSources.SourceCapture | null = null;
  static new(resources: PreviewResources): Reader {const reader = Reader.pending(); reader.resources = resources; return reader;}
  static pending(): Reader {return new Reader();}
  push(capture: PreviewCapture, decision: Decision, origin: DecisionOrigin): void {this.decisions.push({capture, decision, origin});}
  private decide(index: number, capture: PreviewCapture): Decision {const decided = this.decisions[index]; if (decided === undefined) throw Flow.need(capture); if (!equal(decided.capture, capture)) throw Flow.original('conflict'); if ('rejected' in decided.decision) throw Flow.fail(new Failure(decided.decision.rejected.error, FailureCause.NativeRejection(decided.origin))); return decided.decision;}
  async read(db: Connection, request: PaperContextRequest): Promise<PaperContextPreview> {
    if (this.resources === null) throw Flow.original('unavailable'); let header; try {header = await this.resources.header(db, request);} catch (cause) {if (!(cause instanceof Failure)) throw cause; throw Flow.fail(cause);} this.decide(0, header);
    let budget; try {budget = await this.resources.preflight(db, request);} catch (cause) {if (!(cause instanceof Failure)) throw cause; throw Flow.fail(cause);} this.decide(1, budget);
    let snapshot; try {snapshot = await this.resources.snapshot(db, request);} catch (cause) {if (!(cause instanceof Failure)) throw cause; throw Flow.fail(cause);} const decided = this.decide(2, snapshot); if ('previewed' in decided) return decided.previewed.preview; throw Flow.original('corrupt');
  }
  async turnSourcesIn(db: Connection, request: readingSources.Request): Promise<Step> {
    if (db.inTransaction) throw Error.unsettled(); let captured; try {captured = await readingSources.captureSources(db, request);} catch (cause) {if (!(cause instanceof Failure)) throw cause; throw Error.sourceFailure(cause);} this.sourceCapture ??= captured; if (!equal(this.sourceCapture, captured)) throw Error.sources(new readingSources.Error('Conflict')); try {readingSources.validateCaptureIds(captured);} catch (cause) {if (!(cause instanceof readingSources.Error)) throw cause; throw Error.sources(cause);}
    const snapshot = captured.snapshotRequest(request); let preview; try {preview = await this.read(db, snapshot);} catch (cause) {if (!(cause instanceof Flow)) throw cause; if (cause.kind === 'need') return {kind: 'need', need: {kind: 'preview', capture: cause.need}}; throw Error.sourceFailure(cause.failure);} try {return {kind: 'complete', output: {kind: 'turnSources', value: readingSources.completeSources(request, captured, preview)}};} catch (cause) {if (!(cause instanceof readingSources.Error)) throw cause; throw Error.sources(cause);}
  }
}
type AttemptResult = {Ok: Step} | {Err: Error};
export async function attempt(store: AppStore, operation: Operation, reader: Reader): Promise<readonly [Reader, AttemptResult]> {
  const task = new OwnedTask(async () => {try {
    let guard; try {guard = await store.connection();} catch {throw Error.domain('unavailable');} try {const result = await guarded(guard, async db => {let result: AttemptResult; try {if (operation.kind === 'preview') {try {result = {Ok: {kind: 'complete', output: {kind: 'preview', value: await attemptIn(db, operation.request, reader)}}};} catch (cause) {if (!(cause instanceof BoundaryError)) throw cause; result = cause.kind === 'failure' ? {Err: new Error('Boundary', cause.failure)} : {Ok: {kind: 'need', need: {kind: 'preview', capture: cause.pause.need()}}};}} else result = {Ok: await reader.turnSourcesIn(db, operation.request)};} catch (cause) {if (!(cause instanceof Error)) throw cause; result = {Err: cause};} return {value: result, unknown: db.inTransaction || 'Err' in result && result.Err.needsRecovery()};}); return {Ok: [reader, result] as const};} finally {await guard.close();}
  } catch (cause) {if (!(cause instanceof Error)) throw cause; return {Err: cause} as const;}});
  let result; try {result = await task.take();} catch {throw Error.unsettled();} if ('Err' in result) throw result.Err; return result.Ok;
}
async function attemptIn(db: Connection, request: PaperContextRequest, reader: Reader): Promise<PaperContextPreview> {
  let tx; try {tx = await OwnedTransaction.begin(db);} catch (cause) {throw BoundaryError.failure(new BoundaryFailure(Failure.sql('unavailable' as PaperContextError, 'begin', cause), 'begin', 'notStarted'));}
  let result; try {result = {ok: true, value: await reader.read(db, request)} as const;} catch (cause) {if (!(cause instanceof Flow)) {await tx[Symbol.asyncDispose](); throw cause;} result = {ok: false, error: cause} as const;}
  const settled = await settleWith(tx, result, 'read', true, false, () => 'unavailable' as PaperContextError, () => 'unavailable' as PaperContextError); return confirmWith(db, settled, true, () => 'unavailable' as PaperContextError);
}
