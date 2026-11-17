import type {Connection} from '../storage/connection.mts';
import type {DatabaseGuard} from './database.mts';

/** Unwinding a compatibility transaction leaves the original owner blocked. */
export async function run<Value>(guard: DatabaseGuard,
  operation: (connection: Connection) => Promise<{readonly value: Value; readonly unknown: boolean}>): Promise<Value> {
  return runMut(guard, operation);
}
export async function runMut<Value>(guard: DatabaseGuard,
  operation: (connection: Connection) => Promise<{readonly value: Value; readonly unknown: boolean}>): Promise<Value> {
  try {
    const {value, unknown} = await operation(guard.raw);
    if (unknown) guard.requireRecovery();
    return value;
  } catch (cause) {guard.requireRecovery(); throw cause;}
}
