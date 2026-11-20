// Original metadata/errors.rs. Host failure cannot erase a previously committed first save.
import {DataError} from '../../../../data-interface/error.mts';
import {MetadataFailure, type MetadataProblem} from '../../../literature-metadata/index.mts';
import {SaveOutcome} from '../../../literature-catalog/save.mts';
import {SafeDatabaseError} from '../../../native/safe-database-error.mts';
import {NativeHostError} from '../../../native/diagnostics.mts';
import type {NativeHost} from '../../../native/transport.mts';
export function owner(cause: unknown): NativeHostError {
  if (!(cause instanceof DataError)) throw cause;
  const problem: MetadataProblem = cause.kind === 'Sql' ? {kind: 'database', diagnostic: SafeDatabaseError.sql('owner', cause.cause)} : {kind: 'owner', diagnostic: ({Unavailable: 'DATA_RUNTIME_UNAVAILABLE', Pair: 'DATA_RUNTIME_PAIR_INVALID', Log: 'DATA_RUNTIME_LOG', Admission: 'DATA_RUNTIME_ADMISSION'} as const)[cause.kind]}; return new MetadataFailure('owner', problem, {state: 'notStarted'}).native();
}
export function unknown(phase: string, cause: string): NativeHostError {return new MetadataFailure(phase, {kind: 'owner', diagnostic: cause}, {state: 'unknown'}).native();}
export function bind(host: NativeHost, error: unknown): NativeHostError {if (!(error instanceof NativeHostError)) throw error; const identity = host.requestIdentity(); if (identity !== null) {error.instanceId = identity[0]; error.requestId = identity[1];} return error;}
export function committed(error: unknown, id: string, full: boolean): NativeHostError {if (!(error instanceof NativeHostError)) throw error; const failure = new MetadataFailure('projection', {kind: 'owner', diagnostic: 'METADATA_RESULT_UNAVAILABLE'}, {state: 'committed'}); failure.itemId = id; if (full) failure.firstSave = SaveOutcome.Committed(id); error.literatureMetadata = failure; return error;}
