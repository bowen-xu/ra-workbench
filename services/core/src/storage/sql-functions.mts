/** Physical scalar-registration port. Original producers own callback behavior. */
export interface SqlFunctionOptions {
  readonly deterministic?: boolean;
  readonly innocuous?: boolean;
  readonly directOnly?: boolean;
  readonly varargs?: boolean;
}
export interface SqlFunctions {
  function<F extends (...args: never[]) => unknown>(name: string, options: SqlFunctionOptions, implementation: F): unknown;
}
