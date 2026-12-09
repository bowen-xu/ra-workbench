import {typedArrayRows as readArrayRows} from '../../sqlite-values.mts';
import {Database} from '../../../../src/data-interface/database.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import {withSqlGuard} from '../../sqlite-guard.mts';
import {openDatabase} from '../../notes/document-save-fixture.mts';
import type {ServiceLifecyclePlatform} from './service-lifecycle-original-contract.mts';
import {platform} from './save-original-platform-node.mts';

/** Original Future polling, actual owned-operation release and mpsc only; no Core action or outcome is implemented by this bridge. */
export interface NalLifecyclePlatform extends ServiceLifecyclePlatform {
  pollPending<T>(pending: Promise<T>): Promise<boolean>;
}
export const tasks: NalLifecyclePlatform = platform;
export {Database, openDatabase};
export type {Connection};
export const WAIT = 8000;
export async function rows(db: Connection, sql: string): Promise<readonly (readonly unknown[])[]> {
  const statement = await db.prepare(sql);
  try {return (await readArrayRows(statement, []));} finally {await statement.finalize();}
}
export function locked<T>(db: Database, action: (raw: Connection) => T | Promise<T>): Promise<T> {
  return withSqlGuard(() => db.lock(), action);
}
