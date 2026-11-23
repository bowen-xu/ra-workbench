// Original nal_bootstrap/errors.rs. Safe source diagnostics retain phase and settlement outcome.
import {bootstrapProblem,bootstrapOutcome,databaseError} from '../../../native/domain-diagnostics.mts';
import {traceError} from '../../service-error.mts';
import {DataError} from '../../../../data-interface/error.mts';
import {BootstrapProblem, BootstrapFailure, type BootstrapCause} from '../../../literature-nal-bootstrap/index.mts';
import {SafeDatabaseError} from '../../../native/safe-database-error.mts';
import type {NativeHost} from '../../../native/transport.mts';
import {NativeHostError} from '../../../native/diagnostics.mts';
import type {LiteratureTraceService} from '../../service.mts';
export function owner(cause: unknown): NativeHostError {
  if (!(cause instanceof DataError)) throw cause;
  const kind = ({Unavailable: 'DATA_RUNTIME_UNAVAILABLE', Pair: 'DATA_RUNTIME_PAIR_INVALID', Sql: 'DATA_RUNTIME_STORAGE', Log: 'DATA_RUNTIME_LOG', Admission: 'DATA_RUNTIME_ADMISSION'} as const)[cause.kind];
  const diagnostic: BootstrapCause = cause.kind === 'Sql' ? {kind: 'database', diagnostic: SafeDatabaseError.sql('owner', cause.cause)} : {kind: 'owner', diagnostic: kind};
  const error = traceError('storage_error', `关系存储暂时不可用：${kind}`); error.bootstrapProblem = bootstrapProblem(new BootstrapProblem('legacyHeader', 'network', diagnostic)); return error;
}
export function failure(failure: BootstrapFailure): NativeHostError {const error = traceError(failure.outcome.status === 'unknown' ? 'storage_error' : failure.problem.code(), failure.toString()); error.bootstrapProblem = bootstrapProblem(failure.problem); error.bootstrapOutcome = bootstrapOutcome(failure.outcome); error.bootstrapRollbackError = databaseError(failure.rollbackError); return error;}
export function unknown(message: string): NativeHostError {const error = traceError('storage_error', message); error.bootstrapOutcome = bootstrapOutcome({status: 'unknown', observedRevision: null}); return error;}
export function bind(host: NativeHost, error: unknown): NativeHostError {if (!(error instanceof NativeHostError)) throw error; const identity = host.requestIdentity(); if (identity !== null) {error.instanceId = identity[0]; error.requestId = identity[1];} return error;}
