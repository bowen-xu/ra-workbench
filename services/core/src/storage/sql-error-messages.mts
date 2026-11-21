/** Fixed SQLite RESTRICT-trigger text, verified against src/fkey.c at 9d7c5df.
 * It contains no database value; other engine text still requires declaration. */
const SQLITE_FIXED_TRIGGER_REASONS: ReadonlySet<string> = new Set(['FOREIGN KEY constraint failed']);

/** Messages declared by an owned SQL producer, never learned from a database,
 * query parameters, provider output or arbitrary engine error text. */
export function sqlErrorMessages(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length > 1024) throw new TypeError('SQLITE_ERROR_MESSAGES_INVALID');
  const result = new Set<string>();
  for (const message of value) {
    if (typeof message !== 'string' || message.length === 0 || message.length > 512 || !message.isWellFormed() || /[\u0000-\u001f\u007f-\u009f]/u.test(message)) throw new TypeError('SQLITE_ERROR_MESSAGES_INVALID');
    result.add(message);
  }
  return [...result];
}

/** Extract fixed RAISE literals from verified, application-owned migration
 * sources. This is a catalog builder, not a parser or validator for untrusted SQL.
 * Expressions are deliberately excluded; SQL and database contents never cross
 * into diagnostics just because they contain a matching-looking substring. */
export function staticSqlErrorMessages(sources: readonly string[]): readonly string[] {
  const result = new Set<string>();
  for (const sql of sources) {
    for (const match of sql.matchAll(/\braise\s*\(\s*(?:abort|fail|rollback)\s*,\s*'((?:[^']|'')*)'\s*\)/giu)) {
      if (match[1] !== undefined) result.add(match[1].replaceAll("''", "'"));
    }
  }
  return sqlErrorMessages([...result]);
}

export function sqlTriggerMessage(errno: number, operation: string, message: unknown, declared: ReadonlySet<string>): string | undefined {
  return errno === 1811 && (operation === 'step' || operation === 'exec' || operation === 'reset' || operation === 'finalize') && typeof message === 'string' && (declared.has(message) || SQLITE_FIXED_TRIGGER_REASONS.has(message)) ? message : undefined;
}
