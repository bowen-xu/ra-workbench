// Original literature_trace/service/save/errors.rs. Owner SQL diagnostics retain no raw SQL failure.
import type {CatalogSaveRejection} from '@research-assistant/workbench-backend-sdk/catalog-save';
import {DataError} from '../../../../data-interface/error.mts';
import {SaveOutcome, SaveFailure, SafeDatabaseError} from '../../../literature-catalog/save/error.mts';
import type {NativeHost} from '../../../native/transport.mts';
import type {NativeHostError} from '../../../native/diagnostics.mts';
import {LiteratureTraceService} from '../../service.mts';
export function ownerFailure(cause: unknown): NativeHostError {if (!(cause instanceof DataError)) throw cause;
  const category = {Unavailable: 'DATA_RUNTIME_UNAVAILABLE', Pair: 'DATA_RUNTIME_PAIR_INVALID', Sql: 'DATA_RUNTIME_STORAGE', Log: 'DATA_RUNTIME_LOG', Admission: 'DATA_RUNTIME_ADMISSION'}[cause.kind];
  const error = LiteratureTraceService.error('storage_error', `Core数据拥有者不可用：${category}`);
  if (cause.kind === 'Sql') {const safe = SafeDatabaseError.sql('owner', cause.cause); error.saveDatabaseError = new SafeDatabaseError('storage_error', 'owner', 'owner_sql_failed', safe.sqliteCode, safe.sqliteExtendedCode, null);}
  return error;
}
export function unknown(message: string): NativeHostError {const error = LiteratureTraceService.error('storage_error', message); error.saveOutcome = SaveOutcome.Unknown; return error;}
export function storage(failure: SaveFailure): NativeHostError {
  const error = LiteratureTraceService.error('storage_error', `文献数据库操作失败：${failure}`); error.saveOutcome = failure.outcome; error.saveRollbackError = failure.rollbackError;
  if (failure.cause.kind === 'data') error.dataError = failure.cause.diagnostic; else error.saveDatabaseError = failure.cause.diagnostic; return error;
}
export function bind(host: NativeHost, error: NativeHostError): NativeHostError {const identity = host.requestIdentity(); if (identity !== null) {error.instanceId = identity[0]; error.requestId = identity[1];} return error;}
export function rejected(host: NativeHost, reason: CatalogSaveRejection): NativeHostError {return host.error('invalid_input', reason.kind === 'unsupportedType' ? `不支持的文献类型：${reason.itemType}` : '标题不能为空');}
