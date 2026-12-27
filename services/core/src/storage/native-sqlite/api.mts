import koffi from 'koffi';
import {NativeSqliteError} from './types.mts';
type ForeignFunction = ReturnType<ReturnType<typeof koffi.load>['func']>;
const libraries = new Map<string, ReturnType<typeof create>>();
export const Scalar = koffi.proto('void RaSqlScalar(void *context, int argc, void *argv)');
export const Authorizer = koffi.proto('int RaSqlAuthorizer(void *data, int action, const char *arg1, const char *arg2, const char *database, const char *accessor)');
export const CommitHook = koffi.proto('int RaSqlCommitHook(void *data)');
export const RollbackHook = koffi.proto('void RaSqlRollbackHook(void *data)');
export const UpdateHook = koffi.proto('void RaSqlUpdateHook(void *data, int action, const char *database, const char *table, int64_t rowid)');
function create(path: string) {
  const lib = koffi.load(path), fn = (signature: string) => lib.func(signature);
  return {
    version: fn('const char *sqlite3_libversion()'), sourceId: fn('const char *sqlite3_sourceid()'),
    open: fn('int sqlite3_open_v2(const char *file, _Out_ void **db, int flags, const char *vfs)'),
    close: fn('int sqlite3_close(void *db)'), extended: fn('int sqlite3_extended_errcode(void *db)'), extendedResults: fn('int sqlite3_extended_result_codes(void *db, int enabled)'),
    errorMessage: fn('const char *sqlite3_errmsg(void *db)'),
    exec: fn('int sqlite3_exec(void *db, const char *sql, void *callback, void *data, void *message)'),
    prepare: fn('int sqlite3_prepare_v2(void *db, const char *sql, int bytes, _Out_ void **statement, void *tail)'),
    step: fn('int sqlite3_step(void *statement)'), finalize: fn('int sqlite3_finalize(void *statement)'), reset: fn('int sqlite3_reset(void *statement)'), clearBindings: fn('int sqlite3_clear_bindings(void *statement)'),
    count: fn('int sqlite3_column_count(void *statement)'), columnName: fn('const char *sqlite3_column_name(void *statement, int column)'), columnType: fn('int sqlite3_column_type(void *statement, int column)'),
    readonly: fn('int sqlite3_stmt_readonly(void *statement)'), totalChanges: fn('int64_t sqlite3_total_changes64(void *db)'),
    statementStatus: fn('int sqlite3_stmt_status(void *statement, int counter, int reset)'),
    parameterCount: fn('int sqlite3_bind_parameter_count(void *statement)'), parameterName: fn('const char *sqlite3_bind_parameter_name(void *statement, int parameter)'),
    bindNull: fn('int sqlite3_bind_null(void *statement, int parameter)'), bindInteger: fn('int sqlite3_bind_int64(void *statement, int parameter, int64_t value)'), bindReal: fn('int sqlite3_bind_double(void *statement, int parameter, double value)'),
    bindText: fn('int sqlite3_bind_text64(void *statement, int parameter, const void *value, uint64_t bytes, intptr_t destructor, uint8_t encoding)'),
    bindBlob: fn('int sqlite3_bind_blob64(void *statement, int parameter, const void *value, uint64_t bytes, intptr_t destructor)'), bindEmptyBlob: fn('int sqlite3_bind_zeroblob64(void *statement, int parameter, uint64_t bytes)'),
    integer: fn('int64_t sqlite3_column_int64(void *statement, int column)'), real: fn('double sqlite3_column_double(void *statement, int column)'), text: fn('const void *sqlite3_column_text(void *statement, int column)'), blob: fn('const void *sqlite3_column_blob(void *statement, int column)'), bytes: fn('int sqlite3_column_bytes(void *statement, int column)'),
    valueType: fn('int sqlite3_value_type(void *value)'), valueInteger: fn('int64_t sqlite3_value_int64(void *value)'), valueReal: fn('double sqlite3_value_double(void *value)'), valueText: fn('const void *sqlite3_value_text(void *value)'), valueBlob: fn('const void *sqlite3_value_blob(void *value)'), valueBytes: fn('int sqlite3_value_bytes(void *value)'),
    resultNull: fn('void sqlite3_result_null(void *context)'), resultInteger: fn('void sqlite3_result_int64(void *context, int64_t value)'), resultReal: fn('void sqlite3_result_double(void *context, double value)'),
    resultText: fn('void sqlite3_result_text64(void *context, const void *value, uint64_t bytes, intptr_t destructor, uint8_t encoding)'),
    resultBlob: fn('void sqlite3_result_blob64(void *context, const void *value, uint64_t bytes, intptr_t destructor)'), resultEmptyBlob: fn('int sqlite3_result_zeroblob64(void *context, uint64_t bytes)'), resultError: fn('void sqlite3_result_error(void *context, const char *message, int bytes)'),
    changes: fn('int64_t sqlite3_changes64(void *db)'), lastId: fn('int64_t sqlite3_last_insert_rowid(void *db)'), autocommit: fn('int sqlite3_get_autocommit(void *db)'), busyTimeout: fn('int sqlite3_busy_timeout(void *db, int milliseconds)'), interrupt: fn('void sqlite3_interrupt(void *db)'),
    backupInit: fn('void *sqlite3_backup_init(void *destination, const char *destination_name, void *source, const char *source_name)'),
    backupStep: fn('int sqlite3_backup_step(void *backup, int pages)'), backupFinish: fn('int sqlite3_backup_finish(void *backup)'),
    setAuthorizer: lib.func('sqlite3_set_authorizer', 'int', ['void*', koffi.pointer(Authorizer), 'void*']),
    setCommitHook: lib.func('sqlite3_commit_hook', 'void*', ['void*', koffi.pointer(CommitHook), 'void*']),
    setRollbackHook: lib.func('sqlite3_rollback_hook', 'void*', ['void*', koffi.pointer(RollbackHook), 'void*']),
    setUpdateHook: lib.func('sqlite3_update_hook', 'void*', ['void*', koffi.pointer(UpdateHook), 'void*']),
    createFunction: lib.func('sqlite3_create_function_v2', 'int', ['void*','str','int','int','void*',koffi.pointer(Scalar),'void*','void*','void*']),
  };
}
export type Api = ReturnType<typeof create>;
/** The application must explicitly select and validate its library resource. */
export function apiFor(path: string): Api {let api = libraries.get(path); if (api === undefined) {api = create(path); libraries.set(path, api);} return api;}
export function asynchronous(fn: ForeignFunction, args: readonly unknown[]): Promise<number> {
  return new Promise((resolve, reject) => fn.async(...args, (cause: unknown, value: unknown) => {
    if (cause !== null && cause !== undefined) reject(cause);
    else if (typeof value !== 'number' || !Number.isInteger(value)) reject(new NativeSqliteError(21, 'native_result'));
    else resolve(value);
  }));
}
const UTF8_DECODER = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
function decodeByteSlice(pointer: unknown, length: number, offset = 0): Uint8Array {
  if (length === 0) return new Uint8Array(0);
  if (!Number.isSafeInteger(length) || length < 0 || !Number.isSafeInteger(offset) || offset < 0 || pointer == null) throw new NativeSqliteError(20, 'column_bytes');
  const value: unknown = koffi.decode(pointer, offset, 'uint8_t', length);
  if (value instanceof Uint8Array) return value;
  if (Array.isArray(value) && value.every(byte => typeof byte === 'number' && Number.isInteger(byte) && byte >= 0 && byte <= 255)) return Uint8Array.from(value);
  throw new NativeSqliteError(20, 'column_bytes');
}
export function copyBytes(pointer: unknown, length: number, offset = 0): Buffer {
  if (length === 0) return Buffer.alloc(0);
  return Buffer.from(decodeByteSlice(pointer, length, offset));
}
export function readText(pointer: unknown, length: number): string {
  if (length === 0) return '';
  try {return UTF8_DECODER.decode(decodeByteSlice(pointer, length));}
  catch (cause) {throw new NativeSqliteError(20, 'invalid_column_type', {cause});}
}
