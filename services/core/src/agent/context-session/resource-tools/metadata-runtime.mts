import {isJsonObject} from '@research-assistant/agent-core/primitives';
import {WritingSubmissionError} from '../../writing-submission.mts';
// Original resource_tools/metadata_runtime.rs: invocation-local ordered reads, finite metadata producer.
import {isDeepStrictEqual} from 'node:util';
import type {ToolCall} from '@research-assistant/agent-core/model';
import type {ToolOutput} from '@research-assistant/agent-core/runner';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Failure} from '../../../ai/structured-resource-validation/flow.mts';
import {PaperMetadataError} from '../../paper-metadata.mts';
import type {WritingContextReader} from '../../writing-context.mts';
import {runMut} from '../../../data-interface/guarded-transaction.mts';
import {ContextReadMode} from '../../../data-interface/sql-immediate/writing-context-read.mts';
import {HbsOutcome} from '../../../hbs-storage/boundary.mts';
import {HbsOperationError} from '../../../runtime-plugins/literature-hbs/index.mts';
import {NativeHostError, NativeProfile} from '../../../runtime-plugins/native/index.mts';
import {SourceReadError} from '../../../runtime-plugins/literature-trace/service.mts';
import type {ContextMetadataCapture, ContextMetadataResources} from '../../../runtime-plugins/context-metadata.mts';
import type {AppStore} from '../../../storage/index.mts';
import type {Connection} from '../../../storage/connection.mts';
import {nativeScopeForContext, type OwnedWritingScope} from '../../writing-resources.mts';
import {Error} from '../error.mts';
import {source} from '../catalog.mts';
import {ResourceTools, contextOutput} from '../resource-tools.mts';
export class Cache {
  rows: [ContextMetadataCapture, string][] = []; scope: OwnedWritingScope | null = null; writing = false;
  resolved(capture: ContextMetadataCapture, body: string): void {this.rows.push([capture, body]);}
  clone(): Cache {const next = new Cache(); next.rows = [...this.rows]; next.scope = this.scope; next.writing = this.writing; return next;}
}
export type Step = {kind: 'Complete'; value: JsonValue} | {kind: 'Resources'} | {kind: 'Writing'} | {kind: 'Project'; capture: ContextMetadataCapture};
export type StepResult = {ok: true; step: Step} | {ok: false; error: SourceReadError};
type HaltValue = {kind: 'Context'; error: Error} | {kind: 'Data'; failure: Failure<PaperMetadataError>}
  | {kind: 'Resources' | 'WritingResources'} | {kind: 'Writing'; error: unknown} | {kind: 'Project'; capture: ContextMetadataCapture};
class Halt extends globalThis.Error {constructor(readonly value: HaltValue) {super(value.kind);}}
const contextError = (error: Error): SourceReadError => SourceReadError.context(error);
export function workerUnsettled(): SourceReadError {return SourceReadError.native(NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'context_metadata_worker_unsettled', '文献来源读取尚未确认收尾；请核对原调用，不要自动重复写入。'), 'execution', HbsOutcome.Unknown);}
function metadataOutput(result: {ok: true; value: JsonValue} | {ok: false; error: SourceReadError}, record: SubmissionRecord, call: ToolCall): ToolOutput {if (result.ok) return contextOutput(result); const error = result.error; const failure = error.value; return failure.kind === 'Context' && failure.failure.cause.kind === 'original' ? contextOutput({ok: false, error: failure.failure.error}) : error.intoOutput(record, call);}
export async function runtimeMetadataRead(this: ResourceTools, call: ToolCall): Promise<ToolOutput | null> {
  if (this.store.paperMetadataSource() !== null || !['research_read_source', 'research_search_sources'].includes(call.name) || call.name === 'research_read_source' && isJsonObject(call.arguments) && call.arguments.view === 'structured') return null;
  try {const guard = await this.store.connection(); try {if (!(await this.selectedEntries(guard.raw, call)).some(entry => entry.resource?.kind === 'paperMetadata')) return null;} finally {await guard.close();}} catch {return null;}
  const binding = this.store.nativeNoteTrace();
  if (binding === null) {
    let cache = new Cache(); for (;;) {let result; try {[cache, result] = await attempt(this.store, this.record, call, null, cache);} catch (cause) {if (!(cause instanceof SourceReadError)) throw cause; return metadataOutput({ok: false, error: cause}, this.record, call);} if (!result.ok) return metadataOutput(result, this.record, call); const step = result.step; if (step.kind === 'Writing') continue; if (step.kind === 'Complete') return metadataOutput({ok: true, value: step.value}, this.record, call); return metadataOutput({ok: false, error: SourceReadError.missingBinding()}, this.record, call);}
  }
  try {return metadataOutput({ok: true, value: await binding.service.readContextMetadata(this.store, binding.packageKey, this.record, call)}, this.record, call);} catch (cause) {if (!(cause instanceof SourceReadError)) throw cause; return metadataOutput({ok: false, error: cause}, this.record, call);}
}
export async function attempt(store: AppStore, record: SubmissionRecord, call: ToolCall, resources: ContextMetadataResources | null, cache: Cache): Promise<readonly [Cache, StepResult]> {
  if (cache.scope === null) cache.scope = await nativeScopeForContext(store, record); const binding = store.nativeWritingContext();
  if (cache.writing && binding !== null) {const tools = new ResourceTools(store, record, cache.scope); try {return await binding.readContext(store, record.request_id, ContextReadMode.CoreProofs, async (db, reader) => {const next = cache.clone(), result = await evaluate(tools, db, call, resources, next, reader); return [next, result];});} catch (cause) {if (!(cause instanceof WritingSubmissionError)) throw cause; throw new SourceReadError({kind: 'Writing', error: cause});}}
  let guard; try {guard = await store.connection();} catch {throw contextError(new Error('Unavailable'));}
  try {
    const tools = new ResourceTools(store, record, cache.scope), result = await runMut<StepResult>(guard, async db => {
      if (db.inTransaction) return {value: {ok: false, error: workerUnsettled()}, unknown: true}; let result: StepResult;
      try {result = await evaluate(tools, db, call, resources, cache, null);} catch {result = {ok: false, error: workerUnsettled()};}
      const unknown = db.inTransaction; return {value: unknown ? {ok: false, error: workerUnsettled()} : result, unknown};
    }); return [cache, result];
  } catch (cause) {if (cause instanceof SourceReadError) throw cause; throw workerUnsettled();} finally {await guard.close();}
}
async function evaluate(tools: ResourceTools, db: Connection, call: ToolCall, resources: ContextMetadataResources | null, cache: Cache, writing: WritingContextReader | null): Promise<StepResult> {
  let cursor = 0;
  try {const value = await tools.evaluateWith(db, call, async (db, entry) => {
    if (tools.store.writingResourceSource() === null && entry.resource?.kind === 'manuscriptFile') {
      if (writing === null) {if (cache.writing) {try {return await tools.read(db, entry);} catch (cause) {if (!(cause instanceof Error)) throw cause; throw new Halt({kind: 'Context', error: cause});}} throw new Halt({kind: 'WritingResources'});}
      let pieces; try {pieces = await writing.currentFile(db, tools.store.manuscriptDirectory(), entry.resource.resourceId, entry.resource.path);} catch (cause) {throw new Halt({kind: 'Writing', error: cause});} const piece = pieces[0]; if (pieces.length !== 1 || piece === undefined) throw new Halt({kind: 'Context', error: new Error('SourceUnavailable')}); return {...piece, sourceId: entry.identity.sourceId};
    }
    if (entry.resource?.kind !== 'paperMetadata') {try {return await tools.read(db, entry);} catch (cause) {if (!(cause instanceof Error)) throw cause; throw new Halt({kind: 'Context', error: cause});}}
    if (resources === null) throw new Halt({kind: 'Resources'}); let capture; try {capture = await resources.capture(db, entry.resource.resourceId);} catch (cause) {if (!(cause instanceof Failure) || !(cause.error instanceof PaperMetadataError)) throw cause; throw new Halt({kind: 'Data', failure: new Failure(cause.error, cause.cause)});}
    const index = cursor++, saved = cache.rows[index]; if (saved === undefined || !isDeepStrictEqual(saved[0], capture)) {cache.rows.length = index; throw new Halt({kind: 'Project', capture});} return {...source(entry.resource.resourceId, 'metadata', saved[1]), sourceId: entry.identity.sourceId};
  }); return {ok: true, step: {kind: 'Complete', value}};}
  catch (cause) {
    if (cause instanceof Error) return {ok: false, error: contextError(cause)};
    if (!(cause instanceof Halt)) throw cause;
    const stopped = cause.value;
    switch (stopped.kind) {case 'Resources': return {ok: true, step: {kind: 'Resources'}}; case 'WritingResources': cache.writing = true; return {ok: true, step: {kind: 'Writing'}}; case 'Writing': throw stopped.error; case 'Project': return {ok: true, step: {kind: 'Project', capture: stopped.capture}}; case 'Context': return {ok: false, error: contextError(stopped.error)}; case 'Data': return {ok: false, error: new SourceReadError({kind: 'Context', failure: stopped.failure.mapError(error => new Error(error.kind === 'SourceUnavailable' ? 'SourceUnavailable' : 'Unavailable'))})};}
  }
}
