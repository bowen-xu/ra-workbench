// Original literature_trace/service/structured_hbs.rs. One accepted owner covers SQL, postcommit read, and notification.
import {traceError} from '../service-error.mts';
import type {AppStore} from '../../../storage/app-store.mts';
import type {AdoptionDraft, HistoryDraft, Resource, ReviewDraft, WriteDraft, WriteResult} from '../../../structured-resources.mts';
import type {Lease} from '../../../storage/synchronization.mts';
import {BoundaryError, type HbsOutcome} from '../../../hbs-storage/boundary.mts';
import {HbsOperationError} from '../../literature-hbs/failure.mts';
import type {HbsOperation} from '../../literature-hbs/index.mts';
import {RuntimeHbsSources} from '../../literature-hbs/policy.mts';
import {OperationError, operationError, type StructuredOperation, type StructuredOutput} from '../../literature-hbs/operation.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import {NativeHostError} from '../../native/index.mts';
import type {LiteratureTraceService} from '../service.mts';
import {attemptOperation} from './structured-hbs/worker.mts';
import * as selection from './structured-hbs/selection.mts';
import {editableTemplateDecision, hbsDecision, unreviewedSelection, finishStructuredFailure, type Before} from './structured-hbs/calls.mts';
export async function bindResourceTemplate(owner: LiteratureTraceService, store: AppStore, input: AdoptionDraft): Promise<Resource> {return resourceOperation(owner, store, input.templateId, {kind: 'bindTemplate', input}, input.requestId);}
export async function writeTextResource(owner: LiteratureTraceService, store: AppStore, input: WriteDraft): Promise<WriteResult> {return write(owner, store, input, 'textWrite');}
export async function writeResource(owner: LiteratureTraceService, store: AppStore, input: WriteDraft): Promise<WriteResult> {return write(owner, store, input, 'write');}
async function write(owner: LiteratureTraceService, store: AppStore, input: WriteDraft, kind: 'write' | 'textWrite'): Promise<WriteResult> {
  let output; try {output = await structuredOperation(owner, store, input.resourceId, {kind, input});} catch (cause) {throw (cause as OperationError).intoWrite(input.requestId);}
  if (output.kind !== 'write') throw OperationError.unknown().intoWrite(input.requestId); return output.result;
}
export async function structuredHbs(owner: LiteratureTraceService, store: AppStore, id: string, operation: HbsOperation): Promise<unknown> {
  let output; try {output = await structuredOperation(owner, store, id, {kind: 'hbs', operation});} catch (cause) {throw (cause as OperationError).intoHbs();}
  if (output.kind !== 'hbs') throw HbsOperationError.unknown(); return output.value;
}
export async function reviewResource(owner: LiteratureTraceService, store: AppStore, input: ReviewDraft): Promise<Resource> {return resourceOperation(owner, store, input.resourceId, {kind: 'review', input}, input.requestId);}
export async function restoreResourceHistory(owner: LiteratureTraceService, store: AppStore, input: HistoryDraft): Promise<Resource> {return resourceOperation(owner, store, input.resourceId, {kind: 'history', input}, input.requestId);}
async function resourceOperation(owner: LiteratureTraceService, store: AppStore, id: string, operation: StructuredOperation, request: string): Promise<Resource> {
  let output; try {output = await structuredOperation(owner, store, id, operation);} catch (cause) {throw (cause as OperationError).intoResource(request);}
  if (output.kind !== 'resource') throw OperationError.unknown().intoResource(request); return output.resource;
}
async function structuredOperation(owner: LiteratureTraceService, store: AppStore, id: string, operation: StructuredOperation): Promise<StructuredOutput> {
  let result; try {result = await new OwnedTask(async () => {try {return {Ok: await structuredOperationOwned(owner, store, id, operation)};} catch (cause) {if (cause instanceof OperationError) return {Err: cause}; throw cause;}}).take();} catch {throw OperationError.unknown();}
  if ('Err' in result) throw result.Err; return result.Ok!;
}
async function structuredOperationOwned(owner: LiteratureTraceService, store: AppStore, id: string, operation: StructuredOperation): Promise<StructuredOutput> {
  available(owner, 'execution', 'notStarted'); const lifetime = await owner.doiOperations.read();
  let slot: Lease<void> | null = null;
  try {
    available(owner, 'execution', 'notStarted'); let sources = new RuntimeHbsSources(), providerKey: string | null = null, selectionAccepted = false, templateAccepted = false;
    for (;;) {
      sources.policy.restart(); const [next, result] = await attemptOperation(store.clone(), id, operation, sources); sources = next;
      if (result.ok) return result.value;
      if (result.error.kind === 'failure') throw operationError(result.error.failure);
      const pause = result.error.pause, outcome = pause.outcome(), need = pause.need();
      const explicit = () => providerKey ?? store.nativeNoteTrace()?.packageKey ?? null;
      if (need.kind === 'sources') {
        available(owner, 'sources', outcome);
        let reading; try {reading = await new OwnedTask(() => selection.select(owner.catalog, explicit())).take();} catch (cause) {throw asOperation(cause, 'sources', outcome);}
        providerKey = reading.packageKey(); sources.reading = reading; continue;
      }
      if (need.kind === 'editableTemplate' && !templateAccepted) {
        available(owner, 'sources', outcome); try {providerKey = await new OwnedTask(() => selection.selectEditableTemplate(owner.catalog, explicit())).take();} catch (cause) {throw asOperation(cause, 'sources', outcome);} templateAccepted = true;
      }
      if (need.kind === 'unreviewed' && !selectionAccepted) {
        available(owner, 'sources', outcome); try {providerKey = await new OwnedTask(() => selection.selectUnreviewed(owner.catalog, explicit())).take();} catch (cause) {throw asOperation(cause, 'sources', outcome);} selectionAccepted = true;
      }
      const key = need.kind === 'structured' ? sources.reading?.packageKey() ?? null : providerKey;
      if (key === null) throw OperationError.unknown(); if (process.platform === 'win32') throw unsupported(outcome);
      slot ??= await owner.hostMutex.acquire(); const before: Before = {value: null};
      if (need.kind === 'editableTemplate') {
        let decision; try {decision = await editableTemplateDecision(owner, key, need.input, before);} catch (cause) {throw await finishStructuredFailure(owner, key, before, cause as NativeHostError, outcome);}
        if (!sources.policy.storeTemplate(need.slot, need.input, decision[0], decision[1])) throw OperationError.unknown();
      } else if (need.kind === 'structured') {
        let decision; try {decision = await hbsDecision(owner, key, need.input, before);} catch (cause) {throw await finishStructuredFailure(owner, key, before, cause as NativeHostError, outcome);}
        if (!sources.policy.store(need.slot, need.input, decision[0], decision[1])) throw OperationError.unknown();
      } else {
        let selected; try {selected = await unreviewedSelection(owner, key, need.input, before);} catch (cause) {throw await finishStructuredFailure(owner, key, before, cause as NativeHostError, outcome);}
        if (!sources.policy.storeSelection(need.slot, need.input, selected)) throw OperationError.unknown();
      }
    }
  } finally {slot?.release(); lifetime.release();}
}
function available(owner: LiteratureTraceService, phase: string, outcome: HbsOutcome): void {try {owner.available();} catch (cause) {throw OperationError.existing(HbsOperationError.native(cause as NativeHostError, phase, outcome));}}
function asOperation(cause: unknown, phase: string, outcome: HbsOutcome): OperationError {return cause instanceof NativeHostError ? OperationError.existing(HbsOperationError.native(cause, phase, outcome)) : OperationError.unknown();}
function unsupported(outcome: HbsOutcome): OperationError {return OperationError.existing(HbsOperationError.native(traceError('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。'), 'validation', outcome));}
