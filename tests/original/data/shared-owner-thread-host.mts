/**
 * Partial shared-owner host for the migrated retirement-race fixtures.
 *
 * Database owns a real `WorkerConnection`; calls submitted here therefore
 * execute on the same physical SQLite worker and preserve its queue, UDF
 * callback and admission ordering. It intentionally does not claim to create
 * a second physical owner; the two-owner fence case remains a separate gate.
 */
import type {Database} from '../../../services/core/src/data-interface/database.mts';
import type {OwnedThreadCall, OriginalResult} from './retirement-races-types.mts';

function deferred<T>(): {promise: Promise<T>; resolve(value: T): void} {
  let resolve!: (value: T) => void; const promise = new Promise<T>(value => {resolve = value;}); return {promise, resolve};
}

function timeout<T>(promise: Promise<T>, milliseconds: number): Promise<{timedOut: true} | {timedOut: false; value: T}> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve({timedOut: true}), milliseconds);
    promise.then(value => {clearTimeout(timer); resolve({timedOut: false, value});}, () => {clearTimeout(timer); resolve({timedOut: true});});
  });
}

function spawn<Value>(database: Database, operation: (owned: Database) => Promise<OriginalResult<Value>>): OwnedThreadCall<Value> {
  const entered = deferred<void>(), result = deferred<OriginalResult<Value>>();
  void (async () => {entered.resolve(); try {result.resolve(await operation(database));} catch (error) {result.resolve({ok: false, error});}})();
  return {
    async entered(milliseconds: number): Promise<void> {const value = await timeout(entered.promise, milliseconds); if (value.timedOut) throw new Error('shared-owner thread entered timeout');},
    async receive(milliseconds: number) {const value = await timeout(result.promise, milliseconds); return value.timedOut ? {kind: 'timeout' as const} : {kind: 'received' as const, value: value.value};},
    join(): Promise<OriginalResult<Value>> {return result.promise;},
  };
}

export const sharedOwnerThreadHost = {
  async call<Value>(database: Database, operation: (owned: Database) => Promise<Value>): Promise<Value> {return await operation(database);},
  spawn,
};
