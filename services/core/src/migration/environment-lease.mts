import {mkdir, realpath} from 'node:fs/promises';
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {MigrationError} from './contracts.mts';

/** SQLite's native exclusive file lock is released by the OS on process exit. */
export async function acquireEnvironmentLease(directory: string): Promise<{root: string; close(): Promise<void>}> {
  await mkdir(directory, {recursive: true, mode: 0o700});
  const root = await realpath(directory);
  const database = await sqlite3.open(path.join(root, '.environment-lock.sqlite'));
  try {
    await database.exec('pragma busy_timeout=0; pragma locking_mode=exclusive; begin exclusive; commit;');
  } catch (cause) {
    await database.close();
    throw new MigrationError('data_environment_in_use', undefined, cause);
  }
  let closed = false;
  return {root, async close() {
    if (!closed) {closed = true; await database.close();}
  }};
}
