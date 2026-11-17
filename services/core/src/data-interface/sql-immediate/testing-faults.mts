import {AsyncLocalStorage} from 'node:async_hooks';
/** Original cfg(test) transaction fault variants, scoped to one async test call. */
export type SqlFault = {readonly kind: 'none' | 'beforeCommit' | 'rollback' | 'afterCommit'}
  | {readonly kind: 'pause'; readonly entered: () => void; readonly proceed: Promise<void>};
const active = new AsyncLocalStorage<SqlFault>();
export function currentSqlFault(): SqlFault {return active.getStore() ?? {kind: 'none'};}
export function withSqlFault<Value>(fault: SqlFault, operation: () => Promise<Value>): Promise<Value> {return active.run(fault, operation);}
