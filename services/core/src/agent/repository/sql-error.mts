// Original agent/repository/sql_error.rs, c54f796: retain SQL evidence to the owning safe boundary.
export class SqlRepositoryError<E> extends Error {
  private constructor(readonly kind: 'Domain' | 'Sql', readonly original: E | Error) {
    super('repository operation failed');
    this.name = 'SqlRepositoryError';
  }
  static domain<E>(cause: E): SqlRepositoryError<E> {
    return new SqlRepositoryError('Domain', cause);
  }
  static sql<E>(cause: unknown): SqlRepositoryError<E> {
    if (!(cause instanceof Error))
      throw cause;
    return new SqlRepositoryError<E>('Sql', cause);
  }
  domainOr(unavailable: E): E {
    return this.kind === 'Domain' ? this.original as E : unavailable;
  }
}
