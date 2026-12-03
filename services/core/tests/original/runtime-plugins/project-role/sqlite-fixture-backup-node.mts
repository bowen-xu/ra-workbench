// Node binding for original rusqlite Backup::new(source, destination).
// The public driver accepts a filename. Both phases below use SQLite's native
// online backup; the caller retains its source guard until finish, as before.
import {chmod, mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import type {Connection} from '../../../../src/storage/connection.mts';
import type {BackupHandle} from './sqlite-fixture-backup-contract.mts';
export async function startBackup(source: Connection, destination: Connection): Promise<BackupHandle> {
  const parent = resolve('.tmp/tests/sqlite-fixture-backup'); await mkdir(parent, {recursive: true, mode: 0o700});
  const directory = await mkdtemp(join(parent, 'case-')), filename = join(directory, 'snapshot.sqlite');
  let copying: ReturnType<Connection['backup']>;
  try {copying = source.backup(filename);} catch (cause) {await rm(directory, {recursive: true, force: true}); throw cause;}
  let restoring: ReturnType<Connection['backup']> | null = null, copyFinished = false, completed = false;
  let inflight: Promise<boolean> | null = null, finishing: Promise<void> | null = null;
  async function advance(pages: number): Promise<boolean> {
    if (completed) return true;
    if (restoring === null) {
      if (!await copying.step(pages)) return false;
      copyFinished = true; await copying.finish(); await chmod(filename, 0o600);
      restoring = destination.backup(filename, 'main', 'main', false); return false;
    }
    completed = await restoring.step(pages); return completed;
  }
  return {
    step(pages) {
      if (finishing !== null) return Promise.reject(new Error('SQLITE_FIXTURE_BACKUP_FINISHED'));
      if (inflight !== null) return Promise.reject(new Error('SQLITE_FIXTURE_BACKUP_STEP_IN_PROGRESS'));
      inflight = advance(pages); return inflight.finally(() => {inflight = null;});
    },
    finish() {
      if (finishing !== null) return finishing;
      const pending = inflight;
      finishing = (async () => {
        const errors: unknown[] = [];
        if (pending !== null) {const [result] = await Promise.allSettled([pending]); if (result?.status === 'rejected') errors.push(result.reason);}
        if (restoring !== null) try {await restoring.finish();} catch (cause) {errors.push(cause);}
        if (!copyFinished) {copyFinished = true; try {await copying.finish();} catch (cause) {errors.push(cause);}}
        try {await rm(directory, {recursive: true, force: true});} catch (cause) {errors.push(cause);}
        if (errors.length === 1) throw errors[0];
        if (errors.length) throw new AggregateError(errors, 'SQLITE_FIXTURE_BACKUP_CLEANUP_FAILED');
      })();
      return finishing;
    },
  };
}
