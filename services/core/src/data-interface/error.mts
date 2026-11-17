/** Original DataError identity and nested coordinator/SQLite causes remain owned. */
export class DataError extends Error {
  readonly code: string;
  constructor(readonly kind: 'Unavailable' | 'Pair' | 'Sql' | 'Log' | 'Admission', detail = '', cause?: unknown) {
    const code = kind === 'Unavailable' ? 'DATA_RUNTIME_UNAVAILABLE' : kind === 'Pair' ? 'DATA_RUNTIME_PAIR_INVALID'
      : kind === 'Sql' ? 'DATA_RUNTIME_STORAGE' : kind === 'Log' ? 'DATA_RUNTIME_LOG' : 'DATA_RUNTIME_ADMISSION';
    super(code + ': ' + (detail || (kind === 'Unavailable' ? 'data owner is unavailable' : kind)), {cause});
    this.name = 'DataError'; this.code = code;
  }
}
