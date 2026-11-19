import {inspect} from 'node:util';
/** Source data consumed solely by the original import-result writer; diagnostics redact it. */
export class OriginalSqlFailure {
  private constructor(private readonly original: string) {}
  static capture(error: Error): OriginalSqlFailure {return new OriginalSqlFailure(error.message);}
  clone(): OriginalSqlFailure {return new OriginalSqlFailure(this.original);}
  message(): string {return this.original;}
  [inspect.custom](): string {return 'OriginalSqlFailure([redacted])';}
  toJSON(): undefined {return undefined;}
}
