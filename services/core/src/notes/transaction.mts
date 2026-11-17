// Explicit lifetime of the original rusqlite Deferred Transaction on compatibility callers.
import type {Connection} from '../storage/connection.mts';
export async function deferredTransaction<T>(connection: Connection, operation: (transaction: Connection) => Promise<T>): Promise<T> {
  await connection.exec('BEGIN DEFERRED');
  try {const value = await operation(connection); await connection.exec('COMMIT'); return value;}
  catch (cause) {try {await connection.exec('ROLLBACK');} catch { /* Original Transaction Drop is best-effort. Owning Database guard handles recovery. */ } throw cause;}
}
