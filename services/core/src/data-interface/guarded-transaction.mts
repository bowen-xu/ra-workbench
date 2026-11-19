import type {Connection} from '../storage/connection.mts';
import type {DatabaseGuard} from './database.mts';

type Settlement<Value> = {readonly value: Value; readonly unknown: boolean};

/** Unwinding a compatibility transaction leaves the original owner blocked. */
export async function run<Value = unknown, Result extends Settlement<Value> = Settlement<Value>>(guard: DatabaseGuard,
  operation: (connection: Connection) => Promise<Result>): Promise<Result['value']> {
  return runMut(guard, operation);
}
export async function runMut<Value = unknown, Result extends Settlement<Value> = Settlement<Value>>(guard: DatabaseGuard,
  operation: (connection: Connection) => Promise<Result>): Promise<Result['value']> {
  try {
    const {value, unknown} = await operation(guard.raw);
    if (unknown) guard.requireRecovery();
    return value;
  } catch (cause) {guard.requireRecovery(); throw cause;}
}
