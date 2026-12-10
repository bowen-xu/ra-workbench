import type {Database} from '../../database.mts';
import * as contextSession from '../../../agent/context-session.mts';
import {ContextCatalogFailure} from '../../../agent/context-catalog.mts';
import {MaterializationError} from '../../../agent/context-session/sources.mts';
import {isWorkspaceContextError} from '../../../agent/workspace-context.mts';
import type {WorkspaceContextError} from '../../../agent/workspace-context.mts';
import type {WorkspaceContextReader} from '../../../agent/workspace-context.mts';
import {CatalogError} from '@research-assistant/agent-core/conversation';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Flow} from '../../../ai/structured-resource-validation/flow.mts';
import type {SqlImmediateReceipt} from '../types.mts';
import {SqlImmediateFailure, diagnostic} from '../types.mts';
import {executeSql} from '../kernel.mts';
import * as receipts from '../receipts.mts';
import {SourcePause} from '../workspace-source.mts';
import {checkEpoch, identity, replayIn, prepareError, previewHash} from '../context-prepare.mts';
import type {ContextPrepareIntent, ContextPrepareSource} from '../context-prepare.mts';
export class ContextPrepareScopeFailure {
  constructor(readonly error: SqlImmediateFailure, readonly catalog: ContextCatalogFailure) {}
}
export type Prepared = readonly [contextSession.Preview, SqlImmediateReceipt];
export async function prepareContextOwned(database: Database, command: ContextPrepareIntent, source: ContextPrepareSource): Promise<Prepared> {
  try {const result = await prepareContextAttempt(database, command, source); if (result instanceof ContextPrepareScopeFailure) throw result.error; return result;}
  catch (flow) {if (flow instanceof Flow && flow.kind === 'fail') throw flow.failure.error; throw flow;}
}
export async function prepareContextWithReader(database: Database, command: ContextPrepareIntent, source: ContextPrepareSource,
  writing: WorkspaceContextReader): Promise<Prepared | ContextPrepareScopeFailure> {return prepareContextAttempt(database, command, source, writing);}
async function prepareContextAttempt(database: Database, command: ContextPrepareIntent, source: ContextPrepareSource,
  writing?: WorkspaceContextReader): Promise<Prepared | ContextPrepareScopeFailure> {
  if (database !== source.store.sharedAgentConnection()) throw Flow.original(new SqlImmediateFailure('Domain', new CatalogError('InvalidInput')));
  let id; try {id = identity(command);} catch (cause) {throw Flow.original(cause);}
  let preview: contextSession.Preview | undefined; let scopeFailure: ContextCatalogFailure | undefined;
  const pause = new SourcePause(command.request.requestId, 'context-prepare-source-pause');
  const executed = executeSql(database, command.request.requestId, async (tx, fence) => {
    checkEpoch(command, fence);
    await receipts.checkState(tx, command.request.requestId, fence, 'context-prepare');
    await receipts.checkCrossKind(tx, command.request.requestId, fence, 'context-prepare');
    const prior = await receipts.lookupWithResult(tx, id, fence, 'context-prepare', false);
    const replay = await replayIn(tx, command, fence, prior);
    if (replay) {preview = replay; return prior![0];}
    const prepared = contextSession.materializeWithContext(tx, source.store, command.request, source.model, writing ?? null, source.labels, source.inventories, source.ownership).catch((cause: unknown) => {
      if (!(cause instanceof MaterializationError)) throw cause;
      if (cause.kind === 'Source') {
        if (!(cause.original instanceof contextSession.Error)) throw cause.original;
        if (cause.original.kind === 'NativeCatalogUnavailable') {
          if (!(cause.original.detail instanceof ContextCatalogFailure)) throw cause.original.detail;
          scopeFailure = cause.original.detail;
        }
        throw Flow.original(prepareError(command, fence, cause.original));
      }
      if (cause.kind === 'Workspace') {
        if (!(cause.original instanceof Flow)) throw cause.original;
        throw cause.original.mapError((error: unknown) => {
          if (!isWorkspaceContextError(error)) throw error;
          const mapped: Record<WorkspaceContextError, contextSession.Error['kind']> = {invalidInput: 'InvalidInput', conflict: 'ConfirmationMismatch', unavailable: 'SourceUnavailable', budget: 'Budget'};
          return prepareError(command, fence, new contextSession.Error(mapped[error]));
        });
      }
      throw cause;
    });
    preview = await pause.capture(prepared, fence);
    let hash: string; try {hash = previewHash(preview);} catch {throw new SqlImmediateFailure('Invalid', diagnostic(command.request.requestId, fence, 'context-prepare', 'context_prepare_result_encoding_invalid'));}
    const receipt = await receipts.insert(tx, id, fence);
    let changed;
    try {changed = await tx.run('update data_sql_operation_receipts set result_json=?2 where operation_id=?1', command.request.requestId, Buffer.from(encodeJsonValue({sha256: hash})).toString());}
    catch (cause) {throw receipts.storage(command.request.requestId, fence, 'context-prepare-result', cause);}
    if (changed.changes !== 1) throw new SqlImmediateFailure('Corrupt', diagnostic(command.request.requestId, fence, 'context-prepare-result', 'context_prepare_result_proof_not_written'));
    return receipt;
  });
  try {return await pause.finish(executed.then(receipt => {if (!preview) throw new Error('successful preparation has a result'); return [preview, receipt] as const;}));}
  catch (flow) {if (flow instanceof Flow && flow.kind === 'fail' && scopeFailure && flow.failure.error instanceof SqlImmediateFailure) return new ContextPrepareScopeFailure(flow.failure.error, scopeFailure); throw flow;}
}
