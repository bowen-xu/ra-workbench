/** Only the original rusqlite Backup::new(source,destination) physical binding. */
import type {Connection} from '../../../../src/storage/connection.mts';
export interface BackupHandle {step(pages: number): Promise<boolean>; finish(): Promise<void>;}
export type StartBackup = (source: Connection, destination: Connection) => Promise<BackupHandle>;
