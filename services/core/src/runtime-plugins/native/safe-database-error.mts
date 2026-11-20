// Original core/runtime_plugins/native/safe_database_error.rs, Workbench c54f796.
import {inspect} from 'node:util';
import {OriginalSqlFailure} from '../../data-interface/original-sql-failure.mts';
/** libsqlite3-sys ErrorCode Debug names retained by the original wire diagnostic. */
const SQLITE_CODES: Readonly<Record<number, string>> = {2: 'InternalMalfunction', 3: 'PermissionDenied', 4: 'OperationAborted', 5: 'DatabaseBusy',
  6: 'DatabaseLocked', 7: 'OutOfMemory', 8: 'ReadOnly', 9: 'OperationInterrupted', 10: 'SystemIoFailure', 11: 'DatabaseCorrupt', 12: 'NotFound',
  13: 'DiskFull', 14: 'CannotOpen', 15: 'FileLockingProtocolFailed', 17: 'SchemaChanged', 18: 'TooBig', 19: 'ConstraintViolation',
  20: 'TypeMismatch', 21: 'ApiMisuse', 22: 'NoLargeFileSupport', 23: 'AuthorizationForStatementDenied', 25: 'ParameterOutOfRange', 26: 'NotADatabase'};
/** SQL text, bound data and trigger messages remain in the private original failure owner. */
export class SafeDatabaseError {
  private constructor(readonly code: string, readonly phase: string, readonly safeCause: string,
    readonly sqliteCode: string | null, readonly sqliteExtendedCode: number | null, readonly originalSqlFailure: OriginalSqlFailure | null) {}
  static sql(phase: string, cause: unknown): SafeDatabaseError {
    const error = cause instanceof Error ? cause : new Error(String(cause));
    const extended = typeof cause === 'object' && cause !== null && 'errno' in cause && typeof cause.errno === 'number'
      && Number.isInteger(cause.errno) && cause.errno >= -2147483648 && cause.errno <= 2147483647 ? cause.errno : null;
    return new SafeDatabaseError('storage_error', phase, 'sqlite_operation_failed', extended === null ? null : SQLITE_CODES[extended & 255] ?? 'Unknown', extended, OriginalSqlFailure.capture(error));
  }
  /** Original save owner diagnostic deliberately omits the private SQL failure. */
  static ownerSql(cause: unknown): SafeDatabaseError {
    const safe = SafeDatabaseError.sql('owner', cause);
    return new SafeDatabaseError('storage_error', 'owner', 'owner_sql_failed', safe.sqliteCode, safe.sqliteExtendedCode, null);
  }
  static invariant(code: string, phase: string): SafeDatabaseError {return new SafeDatabaseError(code, phase, code, null, null, null);}
  clone(): SafeDatabaseError {
    return new SafeDatabaseError(this.code, this.phase, this.safeCause, this.sqliteCode, this.sqliteExtendedCode,
      this.originalSqlFailure?.clone() ?? null);
  }
  toJSON() {return {code: this.code, phase: this.phase, safeCause: this.safeCause,
    ...(this.sqliteCode === null ? {} : {sqliteCode: this.sqliteCode}), ...(this.sqliteExtendedCode === null ? {} : {sqliteExtendedCode: this.sqliteExtendedCode})};}
  toString(): string {return `${this.code}: ${this.safeCause} (${this.phase})${this.sqliteCode === null ? '' : ` / ${this.sqliteCode}`}${this.sqliteExtendedCode === null ? '' : ` / ${this.sqliteExtendedCode}`}`;}
  [inspect.custom]() {return this.toJSON();}
}
