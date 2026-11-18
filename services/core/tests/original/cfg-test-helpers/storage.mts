/** Original core/storage_backup.rs two-argument cfg(test) entry, c54f796. */
import type {Connection} from '../../../src/storage/connection.mts';
import {backupBeforePendingMigrationsLocked} from '../../../src/storage/backup.mts';

export function backupBeforePendingMigrations(connection: Connection, backupDirectory: string): Promise<string | undefined> {
  return backupBeforePendingMigrationsLocked(connection, backupDirectory, undefined);
}
