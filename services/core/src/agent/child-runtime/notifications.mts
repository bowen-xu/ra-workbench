// Original child_runtime/notifications.rs, c54f796: notify only after committed changes and SQL/fence release.
import type { Database } from '../../data-interface/database.mts';
import type { AppStore } from '../../storage/index.mts';
import type { Connection } from '../../storage/connection.mts';
import { findByChild } from '../repository/subtasks.mts';

export async function parent(db: Connection, child: string): Promise<string | null> {
  return (await findByChild(db, child))?.parent_conversation_id ?? null;
}
export const write = <T, E>(store: AppStore, unavailable: E, operation: (db: Connection) => Promise<readonly [T, string | null]>): Promise<T> => writeAndNotify(store.sharedAgentConnection(), unavailable, operation, parent => store.notifyAgentSubtasksChanged(parent));

export async function writeAndNotify<T, E>(database: Database, unavailable: E, operation: (db: Connection) => Promise<readonly [T, string | null]>, notify: (parent: string) => void): Promise<T> {
  let guard;
  try {
    guard = await database.lock();
  } catch {
    throw unavailable;
  }
  let result: T;
  let parent: string | null;
  try {
    [result, parent] = await operation(guard.raw);
  } finally {
    await guard.close();
  }
  if (parent !== null)
    notify(parent);
  return result;
}
