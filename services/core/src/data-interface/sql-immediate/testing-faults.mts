import {AsyncLocalStorage} from 'node:async_hooks';
/** Original cfg(test) transaction fault variants, scoped to one async test call. */
export type SqlFault = {readonly kind: 'none' | 'beforeCommit' | 'rollback' | 'afterCommit'}
  | {readonly kind: 'pause'; readonly entered: () => void; readonly proceed: Promise<void>};
const active = new AsyncLocalStorage<SqlFault>();
export function currentSqlFault(): SqlFault {return active.getStore() ?? {kind: 'none'};}
export function withSqlFault<Value>(fault: SqlFault, operation: () => Promise<Value>): Promise<Value> {return active.run(fault, operation);}
/** Keep injected SQL faults out of the coordinator's materialize/reclaim
 * admission work. The original test hook only affected the target SQL
 * transaction, not the data-runtime maintenance performed before it. */
export function withoutSqlFault<Value>(operation: () => Promise<Value>): Promise<Value> {
  return active.run({kind: 'none'}, operation);
}
export function withCurrentSqlFault<Value>(fault: SqlFault, operation: () => Promise<Value>): Promise<Value> {
  return active.run(fault, operation);
}
