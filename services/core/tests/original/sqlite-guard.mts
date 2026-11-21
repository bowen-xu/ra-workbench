import type {Connection} from '../../src/storage/connection.mts';
import type {DatabaseGuard} from '../../src/data-interface/database.mts';

/** Original fixture FnOnce reads may return a value or await real SQL. Keep
 * the actual Core admission guard until either result settles, including throw. */
export async function withSqlGuard<T>(acquire: () => Promise<DatabaseGuard>, action: (sql: Connection) => T | Promise<T>): Promise<T> {
  const guard = await acquire();
  try {return await action(guard.raw);}
  finally {await guard.close();}
}
