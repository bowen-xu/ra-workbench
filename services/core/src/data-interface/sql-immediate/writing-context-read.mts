import type {ContextNeed} from '../../agent/writing-context.mts';
import {Flow, FailureCause} from '../../ai/structured-resource-validation.mts';
import type {Connection} from '../../storage/connection.mts';
import type {Database} from '../database.mts';
import {runMut} from '../guarded-transaction.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure} from './types.mts';

export type ContextReadMode = 'coreProofs' | 'snapshot';
export const ContextReadMode = {CoreProofs: 'coreProofs', Snapshot: 'snapshot'} as const;
type Outcome<Value> = {readonly ok: true; readonly value: Value} | {readonly ok: false; readonly error: Flow<SqlImmediateFailure, ContextNeed>};
async function capture<Value>(read: () => Promise<Value>): Promise<Outcome<Value>> {
  try {return {ok: true, value: await read()};} catch (cause) {
    if (!(cause instanceof Flow)) throw cause;
    return {ok: false, error: cause};
  }
}
function readError(flow: Flow<unknown, ContextNeed>, operationId: string): Flow<SqlImmediateFailure, ContextNeed> {
  return flow.mapError(error => {
    const causes: Record<string, string> = {InvalidInput: 'writing_context_invalid_input', Conflict: 'writing_context_changed',
      Unavailable: 'writing_context_unavailable', Budget: 'writing_context_budget'};
    const kind = typeof error === 'object' && error !== null && 'kind' in error ? String(error.kind) : '';
    return new SqlImmediateFailure('Unavailable', SqlImmediateDiagnostic.forOperation(operationId, undefined, 'writing-source-read', causes[kind] ?? 'writing_context_unavailable'));
  });
}

/** Original source read scopes release the guard only after confirmed settlement. */
export async function readWritingContext<Value, Reader>(database: Database, operationId: string, mode: ContextReadMode,
  reader: Reader, read: (connection: Connection, reader: Reader) => Promise<Value>): Promise<Value> {
  const detail = (phase: string, cause: string) => SqlImmediateDiagnostic.forOperation(operationId, undefined, phase, cause);
  const guard = await database.lock().catch(() => {throw Flow.original(new SqlImmediateFailure('Unavailable', detail('writing-source-read', 'source_owner_unavailable')));});
  try {
    const result = await runMut<Outcome<Value>>(guard, async connection => {
      if (connection.inTransaction) return {value: {ok: false, error: Flow.original(new SqlImmediateFailure('Unknown', detail('writing-source-read', 'source_owner_unsettled')))}, unknown: true};
      if (mode === 'coreProofs') {
        const result = await capture(() => read(connection, reader));
        if (connection.inTransaction) {
          const cause = !result.ok && result.error.kind === 'fail' ? result.error.failure.cause : FailureCause.Original;
          return {value: {ok: false, error: Flow.fail({error: new SqlImmediateFailure('Unknown', detail('context-source-read', 'core_read_proof_owner_unsettled')), cause})}, unknown: true};
        }
        return {value: result.ok ? result : {ok: false, error: readError(result.error, operationId)}, unknown: false};
      }
      try {await connection.exec('begin deferred');}
      catch (cause) {
        const unknown = connection.inTransaction;
        return {value: {ok: false, error: Flow.original(new SqlImmediateFailure(unknown ? 'Unknown' : 'Unavailable', detail('writing-source-read', 'source_read_begin_failed').sqlite(cause)))}, unknown};
      }
      const result = await capture(() => read(connection, reader));
      let rollback: unknown;
      try {await connection.exec('rollback');} catch (cause) {rollback = cause;}
      if (rollback !== undefined || connection.inTransaction) {
        const cause = !result.ok && result.error.kind === 'fail' ? result.error.failure.cause : FailureCause.Original;
        return {value: {ok: false, error: Flow.fail({error: new SqlImmediateFailure('Unknown', detail('writing-source-read-rollback', 'source_read_rollback_unconfirmed').sqlite(rollback)), cause})}, unknown: true};
      }
      return {value: result.ok ? result : {ok: false, error: readError(result.error, operationId)}, unknown: false};
    });
    if (!result.ok) throw result.error; return result.value;
  } finally {await guard.close();}
}
