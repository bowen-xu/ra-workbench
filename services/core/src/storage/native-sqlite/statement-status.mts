/** sqlite3_stmt_status counter IDs; validate before crossing the C boundary. */
export function statementCounter(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value)
    || !(value >= 1 && value <= 8 || value === 99)) throw new TypeError('SQLITE_STATEMENT_COUNTER_INVALID');
  return value;
}
/** SQLite returns a signed C int, including its native overflow behavior. */
export function statementCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < -2147483648 || value > 2147483647) throw new TypeError('SQLITE_STATEMENT_COUNT_INVALID');
  return value;
}
