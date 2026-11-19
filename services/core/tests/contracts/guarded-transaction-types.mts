// Compile-only contract: retain the original Result<T, E>, including both callback branches.
import {run, runMut} from '../../src/data-interface/guarded-transaction.mts';
import type {DatabaseGuard} from '../../src/data-interface/database.mts';
import type {Connection} from '../../src/storage/connection.mts';

type Outcome<Value, Failure> = {readonly ok: true; readonly value: Value} | {readonly ok: false; readonly error: Failure};
type Original<Value, Failure> = {readonly Ok: Value} | {readonly Err: Failure};
interface Failure {readonly code: 'original_failure'; readonly operationId: string}

/** Never invoked; checked against actual production declarations by the native TypeScript compiler. */
export async function check(guard: DatabaseGuard, choose: boolean, failure: Failure) {
  const original = run(guard, async connection => {
    const sameConnection: Connection = connection; void sameConnection;
    if (choose) return {value: {Ok: 'original'} as const, unknown: false};
    return {value: {Err: failure} as const, unknown: true};
  });
  const originalResult: Promise<Original<'original', Failure>> = original;
  // @ts-expect-error the failure branch cannot be dropped by inference
  const successOnly: Promise<{readonly Ok: 'original'}> = original;
  // @ts-expect-error the success branch cannot be dropped by inference
  const failureOnly: Promise<{readonly Err: Failure}> = original;
  void originalResult; void successOnly; void failureOnly;

  const mutable = runMut(guard, async () => choose
    ? {value: {ok: true, value: 9007199254740993n} as const, unknown: false}
    : {value: {ok: false, error: failure} as const, unknown: true});
  const mutableResult: Promise<Outcome<9007199254740993n, Failure>> = mutable;
  // @ts-expect-error exact integer values do not become numbers
  const numeric: Promise<Outcome<number, Failure>> = mutable;
  void mutableResult; void numeric;

  // Existing explicit Value callers retain their contextual callback and return type.
  const explicit = run<Outcome<string, Failure>>(guard, async () => choose
    ? {value: {ok: true, value: 'original'}, unknown: false}
    : {value: {ok: false, error: failure}, unknown: true});
  const explicitResult: Promise<Outcome<string, Failure>> = explicit; void explicitResult;
  const explicitMutable: Promise<Original<bigint, Failure>> = runMut<Original<bigint, Failure>>(guard, async () =>
    ({value: choose ? {Ok: 1n} : {Err: failure}, unknown: false})); void explicitMutable;

  const nested: Promise<{readonly value: {readonly unknown: 'payload'}; readonly unknown: 'payload'}> =
    run(guard, async () => ({value: {value: {unknown: 'payload'} as const, unknown: 'payload'} as const, unknown: false}));
  const explicitNested: Promise<{readonly value: number; readonly unknown: boolean}> =
    run<{readonly value: number; readonly unknown: boolean}>(guard, async () => ({value: {value: 7, unknown: true}, unknown: false}));
  void nested; void explicitNested;

  // @ts-expect-error the settlement recovery flag remains mandatory
  void run(guard, async () => ({value: 'missing flag'}));
  // @ts-expect-error a recovery flag cannot be a string
  void runMut(guard, async () => ({value: 'invalid flag', unknown: 'false'}));
  // @ts-expect-error an explicit value contract still rejects incompatible results
  void run<number>(guard, async () => ({value: 'wrong type', unknown: false}));
  // @ts-expect-error callbacks must return their original value as well as the flag
  void run(guard, async () => ({unknown: false}));
}
