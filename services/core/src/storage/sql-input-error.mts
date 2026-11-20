/** Finite prepare diagnostics needed by original deployed-schema readers.
 * Never retain SQL statements, bindings or arbitrary engine error text. */
export interface SqlInputDiagnostic {readonly kind: 'missing-column'; readonly column: string}
export function sqlInputDiagnostic(message: unknown): SqlInputDiagnostic | undefined {
  if (typeof message !== 'string') return;
  const match = /^no such column: ([A-Za-z_][A-Za-z0-9_]{0,127}(?:\.[A-Za-z_][A-Za-z0-9_]{0,127})?)$/u.exec(message);
  return match?.[1] === undefined ? undefined : {kind: 'missing-column', column: match[1]};
}
export function isMissingSqlColumn(cause: unknown, column: string): boolean {
  if (!(cause instanceof Error)) return false;
  if ('code' in cause) {
    if (cause.code !== 'SQLITE_ERROR') return false;
    if ('input' in cause && typeof cause.input === 'object' && cause.input !== null
      && 'kind' in cause.input && cause.input.kind === 'missing-column'
      && 'column' in cause.input && cause.input.column === column) return true;
    return cause.message === `SQLITE_ERROR: no such column: ${column}`;
  }
  return cause.message === `no such column: ${column}`;
}
