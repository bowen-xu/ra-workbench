/** Preserve original UTF8 scalar arity and i64 argument reads on the actual SQL worker. */
import {createConcurrency, sqlWorker} from '../../runtime-plugins/writing-projects/concurrency-original-node.mts';
import type {PreparationConcurrency} from './prepare-model-retention-original-contract.mts';

export function createPreparationConcurrency(): PreparationConcurrency {
  const base = createConcurrency();
  return {...base, scalarFunction(connection, name, arity, flags, callback) {
    if (flags !== 'utf8') throw new TypeError('SQLITE_FUNCTION_ENCODING_INVALID');
    sqlWorker(connection).asyncFunction(name, {directOnly: false}, arity, async (...values: unknown[]) => callback({
      integer(index) {
        const value = values[index];
        if (typeof value !== 'bigint' && !(typeof value === 'number' && Number.isSafeInteger(value))) {
          throw new TypeError('SQLITE_INTEGER_REQUIRED');
        }
        return BigInt(value);
      },
    }), 120000);
  }};
}
