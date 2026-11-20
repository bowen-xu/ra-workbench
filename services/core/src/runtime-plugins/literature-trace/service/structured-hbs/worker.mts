import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original structured_hbs/worker.rs. Attempts settle on their owning guard before any Native pause.
import type {Connection} from '../../../../storage/connection.mts';
import type {AppStore} from '../../../../storage/app-store.mts';
import {runMut} from '../../../../data-interface/guarded-transaction.mts';
import {Failure, FailureCause, type FailureCause as Cause} from '../../../../ai/structured-resource-validation/flow.mts';
import {BoundaryError, BoundaryFailure, message, type HbsNeed, type HbsOutcome, type Outcome} from '../../../../hbs-storage/boundary.mts';
import * as hbs from '../../../../hbs-storage.mts';
import * as preservation from '../../../../hbs-storage/preservation.mts';
import * as resources from '../../../../structured-resources.mts';
import {SafeDatabaseError} from '../../../native/safe-database-error.mts';
import {OwnedTask} from '../../../native/owned-task.mts';
import {RuntimeHbsSources} from '../../../literature-hbs/policy.mts';
import {OperationError, operationError, mapBoundary, type OperationFailure, type StructuredOperation, type StructuredOutput} from '../../../literature-hbs/operation.mts';
type Attempt = readonly [RuntimeHbsSources, Outcome<StructuredOutput, BoundaryError<HbsNeed, OperationFailure>>];
function failure(message: string, phase: string, outcome: HbsOutcome, cause: Cause): BoundaryFailure<OperationFailure> {return new BoundaryFailure(new Failure({kind: 'hbs', error: message}, cause), phase, outcome);}
export async function attemptOperation(store: AppStore, id: string, operation: StructuredOperation, sources: RuntimeHbsSources): Promise<Attempt> {
  let result; try {result = await new OwnedTask(async () => {try {return {Ok: await run(store, id, operation, sources)};} catch (cause) {if (cause instanceof OperationError) return {Err: cause}; throw cause;}}).take();} catch {throw OperationError.unknown();}
  if ('Err' in result) throw result.Err; return result.Ok!;
}
async function run(store: AppStore, id: string, operation: StructuredOperation, sources: RuntimeHbsSources): Promise<Attempt> {
  let content = null;
  if (operation.kind === 'hbs' && operation.operation.kind === 'readPreservation') {try {content = await store.contentRead();} catch (cause) {throw operationError(failure(message(cause), 'read', 'notStarted', FailureCause.Original));}}
  try {
    let db; try {db = await store.connection();} catch (cause) {throw operationError(failure(message(cause), 'begin', 'notStarted', FailureCause.Original));}
    let closed = false;
    try {
      const result = await runMut(db, async raw => {
        let result: Outcome<StructuredOutput, BoundaryError<HbsNeed, OperationFailure>>;
        try {result = {ok: true, value: await execute(operation, sources, raw, id)};} catch (cause) {if (!(cause instanceof BoundaryError)) throw cause; result = {ok: false, error: cause};}
        const recovery = raw.inTransaction || (!result.ok && result.error.kind === 'failure' && result.error.failure.needsRecovery());
        if (recovery) {if (!result.ok && result.error.kind === 'failure') result.error.failure.outcome = 'unknown'; else result = {ok: false, error: BoundaryError.failure(failure('MODEL_STORAGE_ERROR：结构化事务未确认结算。', 'execution', 'unknown', FailureCause.Original))};}
        return {value: result, unknown: recovery};
      });
      if (!result.ok) return [sources, result];
      const value = result.value;
      // History keeps its draft-read and notification under the original DB guard.
      if (operation.kind === 'history' && value.kind === 'resource') {
        try {await resources.attachLatestDraft(db.raw, value.resource);} catch (cause) {
          const error = cause as resources.Error, source = error.kind === 'Database' ? FailureCause.SourceDatabase(SafeDatabaseError.sql('postcommit-read', error.databaseError)) : FailureCause.Original;
          throw OperationError.resource(new BoundaryFailure(new Failure(error, source), 'postcommit-read', 'committed'));
        }
        store.notifyStructuredResourceChanged(value.resource.id, value.resource.paperId ?? undefined); return [sources, {ok: true, value}];
      }
      let paper: string | null | undefined;
      if (operation.kind === 'hbs' && operation.operation.kind === 'commit') {
        if (value.kind !== 'hbs') throw OperationError.unknown();
        const outcome = isJsonObject(value.value) && value.value.type === 'receipt' ? 'committed' : 'notStarted';
        try {paper = (await resources.get(db.raw, id)).paperId;} catch (cause) {
          const error = cause as resources.Error, message = `MODEL_STORAGE_ERROR：${error.commandCode()}：${error.message}`;
          const source = error.kind === 'Database' ? FailureCause.SourceDatabase(SafeDatabaseError.sql('postcommit-read', error.databaseError)) : FailureCause.Original;
          throw operationError(failure(message, 'postcommit-read', outcome, source));
        }
      }
      if (operation.kind === 'textWrite') return [sources, {ok: true, value}];
      // Review/commit preserve drop-before-notify, unlike history above.
      await db.close(); closed = true;
      if (value.kind === 'resource') store.notifyStructuredResourceChanged(value.resource.id, value.resource.paperId ?? undefined);
      else if (value.kind === 'write') store.notifyStructuredResourceChanged(value.result.resource.id, value.result.resource.paperId ?? undefined);
      else if (isJsonObject(value.value) && value.value.type === 'receipt' && paper !== undefined) store.notifyStructuredResourceChanged(id, paper ?? undefined);
      return [sources, {ok: true, value}];
    } finally {if (!closed) await db.close();}
  } finally {content?.release();}
}
async function execute(operation: StructuredOperation, sources: RuntimeHbsSources, db: Connection, id: string): Promise<StructuredOutput> {
  if (operation.kind === 'hbs') {
    try {
      const request = operation.operation, value = request.kind === 'readPreservation' ? await preservation.readWith(sources, db, 'structured', id)
        : request.kind === 'savePreservation' ? await preservation.saveWith(sources, db, 'structured', id, structuredClone(request.value))
        : await hbs.commitWith(sources, db, 'structured', id, request.value);
      return {kind: 'hbs', value};
    } catch (cause) {if (cause instanceof BoundaryError) throw mapBoundary(cause, error => ({kind: 'hbs', error})); throw cause;}
  }
  try {
    switch (operation.kind) {
      case 'bindTemplate': return {kind: 'resource', resource: await resources.adoptTemplateWith(sources, db, structuredClone(operation.input))};
      case 'review': return {kind: 'resource', resource: await resources.reviewWith(sources, db, structuredClone(operation.input), resources.ReviewRoute.Native)};
      case 'history': return {kind: 'resource', resource: await resources.restoreHistoryWith(sources, db, structuredClone(operation.input), resources.ReviewRoute.Native)};
      case 'write': case 'textWrite': return {kind: 'write', result: await resources.writeWith(sources, db, structuredClone(operation.input))};
    }
  } catch (cause) {if (cause instanceof BoundaryError) throw mapBoundary(cause, error => ({kind: 'resource', error})); throw cause;}
}
