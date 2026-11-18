/** Complete original cfg(test) structured_hbs/worker.rs::attempt adapter. */
import type {AppStore} from '../../../../src/storage/app-store.mts';
import {BoundaryError, type HbsNeed, type Outcome} from '../../../../src/hbs-storage/boundary.mts';
import type {HbsOperation} from '../../../../src/runtime-plugins/literature-hbs/index.mts';
import {HbsOperationError} from '../../../../src/runtime-plugins/literature-hbs/failure.mts';
import {RuntimeHbsSources} from '../../../../src/runtime-plugins/literature-hbs/policy.mts';
import {OperationError, operationError} from '../../../../src/runtime-plugins/literature-hbs/operation.mts';
import {attemptOperation} from '../../../../src/runtime-plugins/literature-trace/service/structured-hbs/worker.mts';
export async function attempt(store: AppStore, id: string, operation: HbsOperation, sources: RuntimeHbsSources): Promise<readonly [RuntimeHbsSources, Outcome<unknown, BoundaryError<HbsNeed>>]> {
  let attempted; try {attempted = await attemptOperation(store, id, {kind: 'hbs', operation}, sources);} catch (cause) {if (cause instanceof OperationError) throw cause.intoHbs(); throw cause;}
  const [next, result] = attempted;
  if (result.ok) {if (result.value.kind !== 'hbs') throw HbsOperationError.unknown(); return [next, {ok: true, value: result.value.value}];}
  if (result.error.kind === 'pause') return [next, {ok: false, error: BoundaryError.pause(result.error.pause)}];
  const mapped = operationError(result.error.failure).intoHbs(); if (mapped.value.kind !== 'boundary') throw mapped; return [next, {ok: false, error: BoundaryError.failure(mapped.value.boundary)}];
}
