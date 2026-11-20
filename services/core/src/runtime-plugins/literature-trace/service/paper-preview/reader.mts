import {PluginDataError} from '../../../../data-interface/plugin-resources.mts';
// Original paper_preview/reader.rs. Replay the original prefix in each settled transaction.
import {isDeepStrictEqual as equal} from 'node:util';
import type {ContextText} from '@research-assistant/agent-core/submission';
import type {PaperContextPreviewDecisionV1 as Decision, PaperContextPreview, PaperContextRequest, PaperContextError} from '@research-assistant/workbench-backend-sdk/paper-context-preview';
import type {TraceDecision} from '@research-assistant/workbench-backend-sdk/literature-trace-protocol';
import {Flow, Failure, FailureCause, type DecisionOrigin} from '../../../../ai/structured-resource-validation/flow.mts';
import type {Connection} from '../../../../storage/connection.mts';
import type {AppStore} from '../../../../storage/app-store.mts';
import * as readingSources from '../../../../agent/reading-sources.mts';
import type {ReadingNeed, ReplayObservation, PaperContextReader} from '../../../../agent/reading-context.mts';
import type {RetrievalTraceSource, RetrievalSelection} from '../../../../agent/retrieval-context.mts';
import type {PaperPrepareSource} from '../../../../data-interface/sql-immediate/paper-prepare.mts';
import {runMut as guarded} from '../../../../data-interface/guarded-transaction.mts';
import {BoundaryError, BoundaryFailure, OwnedTransaction, settleWith, confirmWith} from '../../../../hbs-storage/boundary.mts';
import {PreviewResources, type PreviewCapture} from '../../../literature-context/preview.mts';
import {TraceResources, PreparedTrace, TraceDataError, capturePaperTraceIn, consumePreparedTraceIn} from '../../data.mts';
import {OwnedTask} from '../../../native/owned-task.mts';
import {Error} from './failure.mts';
import {isPaper, type Operation, type Output, type Step} from '../paper-preview.mts';
interface Decided {capture: PreviewCapture; decision: Decision; origin: DecisionOrigin}
export interface ResolvedTrace {prepared: PreparedTrace; decision: TraceDecision; origin: DecisionOrigin}
export class Reader implements PaperContextReader {
  resources: PreviewResources | null = null; private readonly decisions: Decided[] = []; sourceCapture: readingSources.SourceCapture | null = null;
  private replayObservation: ReplayObservation | null = null; traceResources: TraceResources | null = null; trace: ResolvedTrace | null = null;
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
  async observeReplay(observation: ReplayObservation): Promise<void> {if (this.replayObservation !== null && !equal(this.replayObservation, observation)) throw Flow.original('conflict'); this.replayObservation ??= observation;}
  async preview(db: Connection, request: PaperContextRequest): Promise<PaperContextPreview> {if (this.resources === null) throw Flow.need({kind: 'resources'}); try {return await this.read(db, request);} catch (cause) {if (!(cause instanceof Flow)) throw cause; if (cause.kind === 'fail') throw cause; throw Flow.need({kind: 'preview', capture: cause.need});}}
  async retrieval(tx: Connection, _source: RetrievalTraceSource | null, selection: RetrievalSelection, paper: string, snapshot: string): Promise<ContextText> {
    try {selection.validate();} catch {throw Flow.original('conflict');} if (this.trace !== null) {const resolved = this.trace; if (!resolved.prepared.matchesPaper(paper, snapshot, selection)) throw Flow.original('conflict'); try {return await consumePreparedTraceIn(tx, resolved.prepared, resolved.decision);} catch (cause) {throw traceFailure(cause, resolved.decision.status === 'rejected' ? resolved.origin : null);}}
    const resources = this.traceResources; this.traceResources = null; if (resources === null) throw Flow.need({kind: 'traceResources'}); let prepared; try {prepared = await capturePaperTraceIn(tx, resources, selection, paper, snapshot);} catch (cause) {throw traceFailure(cause, null);} throw Flow.need({kind: 'trace', prepared});
  }
}
type AttemptResult = {Ok: Step} | {Err: Error};
export async function attempt(store: AppStore, operation: Operation, reader: Reader): Promise<readonly [Reader, AttemptResult]> {
  const task = new OwnedTask(async () => {try {
    const database = store.sharedAgentConnection();
    if (operation.kind === 'status' || operation.kind === 'replay' || operation.kind === 'prepare') {let result: AttemptResult; try {if (operation.kind === 'status') result = {Ok: await sqlStep(() => database.paperPrepareStatusWithReader(operation.intent, reader), value => ({kind: 'status', value}), 'source-read')}; else if (operation.kind === 'replay') result = {Ok: await sqlStep(() => database.replayPaperPrepareWithReader(operation.intent, reader), value => ({kind: 'replay', value}), 'source-read')}; else result = {Ok: await sqlStep(() => database.preparePaperWithReader(operation.intent, {store, model: operation.model} satisfies PaperPrepareSource, reader), value => ({kind: 'prepared', value}), 'write')};} catch (cause) {if (!(cause instanceof Error)) throw cause; result = {Err: cause};} return {Ok: [reader, result] as const};}
    let guard; try {guard = await store.connection();} catch {throw Error.domain('unavailable');} try {const result = await guarded(guard, async db => {let result: AttemptResult; try {if (operation.kind === 'preview') {try {result = {Ok: {kind: 'complete', output: {kind: 'preview', value: await attemptIn(db, operation.request, reader)}}};} catch (cause) {if (!(cause instanceof BoundaryError)) throw cause; result = cause.kind === 'failure' ? {Err: new Error('Boundary', cause.failure)} : {Ok: {kind: 'need', need: {kind: 'preview', capture: cause.pause.need()}}};}} else result = {Ok: await reader.turnSourcesIn(db, operation.request)};} catch (cause) {if (!(cause instanceof Error)) throw cause; result = {Err: cause};} return {value: result, unknown: db.inTransaction || 'Err' in result && result.Err.needsRecovery()};}); return {Ok: [reader, result] as const};} finally {await guard.close();}
  } catch (cause) {if (!(cause instanceof Error)) throw cause; return {Err: cause} as const;}});
  let result; try {result = await task.take();} catch {throw isPaper(operation) ? Error.paperUnsettled() : Error.unsettled();} if ('Err' in result) throw result.Err; return result.Ok;
}
async function sqlStep<T>(read: () => Promise<T>, output: (value: T) => Output, phase: string): Promise<Step> {try {return {kind: 'complete', output: output(await read())};} catch (cause) {if (!(cause instanceof Flow)) throw cause; if (cause.kind === 'need') return {kind: 'need', need: cause.need}; throw Error.sqlFailure(cause.failure, phase);}}
async function attemptIn(db: Connection, request: PaperContextRequest, reader: Reader): Promise<PaperContextPreview> {
  let tx; try {tx = await OwnedTransaction.begin(db);} catch (cause) {throw BoundaryError.failure(new BoundaryFailure(Failure.sql('unavailable' as PaperContextError, 'begin', cause), 'begin', 'notStarted'));}
  let result; try {result = {ok: true, value: await reader.read(db, request)} as const;} catch (cause) {if (!(cause instanceof Flow)) {await tx[Symbol.asyncDispose](); throw cause;} result = {ok: false, error: cause} as const;}
  const settled = await settleWith(tx, result, 'read', true, false, () => 'unavailable' as PaperContextError, () => 'unavailable' as PaperContextError); return confirmWith(db, settled, true, () => 'unavailable' as PaperContextError);
}
function traceFailure(error: unknown, origin: DecisionOrigin | null): Flow<PaperContextError, ReadingNeed> {if (!(error instanceof TraceDataError)) throw error;let cause: FailureCause; if (error.kind === 'Data') {if (!(error.original instanceof PluginDataError)) throw error; cause = FailureCause.SourceData(error.original);} else if (error.kind === 'Rejected' && origin !== null) cause = FailureCause.NativeRejection(origin); else if (error.kind === 'InvalidObservation' || error.kind === 'InvalidDecision') cause = FailureCause.SourceReadUnavailable; else cause = FailureCause.Original; return Flow.fail(new Failure('conflict', cause));}
