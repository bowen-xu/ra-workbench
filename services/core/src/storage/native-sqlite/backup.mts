import {asynchronous} from './api.mts';
import {NativeSqliteError} from './types.mts';
import type {NativeConnection} from './connection.mts';

/** SQLite owns the destination's write transaction until backup_finish. */
export class NativeBackup implements AsyncDisposable {
  private readonly ready: Promise<{destination: NativeConnection; handle: unknown}>;
  private finishing: Promise<void> | undefined;
  private done = false;
  constructor(private readonly source: NativeConnection, openDestination: () => Promise<NativeConnection>) {
    this.ready = source.exclusive(async () => {
      const destination = await openDestination();
      try {
        const handle: unknown = source.api.backupInit(destination.handle, 'main', source.handle, 'main');
        if (handle == null) throw new NativeSqliteError(source.api.extended(destination.handle), 'backup_init');
        source.backups.add(this);
        return {destination, handle};
      } catch (cause) {
        try {await destination.close();} catch (cleanup) {throw new AggregateError([cause, cleanup], 'SQLITE_BACKUP_OPEN_CLEANUP_FAILED', {cause});}
        throw cause;
      }
    });
    // The caller observes the original result through step/finish, even if it
    // starts another operation before awaiting this initialization.
    this.ready.catch(() => undefined);
  }
  step(pages: number): Promise<boolean> {
    return this.source.exclusive(async () => {
      if (this.finishing !== undefined) throw new NativeSqliteError(21, 'backup_finished');
      if (!Number.isInteger(pages) || pages === 0 || pages < -1 || pages > 2147483647) throw new RangeError('SQLITE_BACKUP_PAGES_INVALID');
      if (this.done) return true;
      const {handle} = await this.ready;
      const status = await asynchronous(this.source.api.backupStep, [handle, pages]);
      if (status === 101) return this.done = true;
      if (status !== 0) throw new NativeSqliteError(status, 'backup_step');
      return false;
    });
  }
  finish(): Promise<void> {return this.finishing ?? this.source.finalized(() => this.physicalFinish());}
  /** Connection shutdown drains admitted backup work before calling this. */
  physicalFinish(): Promise<void> {return this.finishing ??= this.release();}
  private async release(): Promise<void> {
    const {destination, handle} = await this.ready;
    const errors: unknown[] = [];
    try {
      const status = await asynchronous(this.source.api.backupFinish, [handle]);
      if (status !== 0) errors.push(new NativeSqliteError(status, 'backup_finish'));
    } catch (cause) {errors.push(cause);}
    // No destination API is used between backup_init and backup_finish.
    this.source.backups.delete(this);
    try {await destination.close();} catch (cause) {errors.push(cause);}
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, 'SQLITE_BACKUP_CLEANUP_FAILED', {cause: errors[0]});
  }
  [Symbol.asyncDispose](): Promise<void> {return this.finish();}
}
