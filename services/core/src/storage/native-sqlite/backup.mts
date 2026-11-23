import {asynchronous} from './api.mts';
import {NativeSqliteError} from './types.mts';
import type {NativeConnection} from './connection.mts';

/** SQLite owns the destination's write transaction until backup_finish. */
export class NativeBackup implements AsyncDisposable {
  private readonly ready: Promise<{other: NativeConnection; handle: unknown}>;
  private finishing: Promise<void> | undefined;
  private done = false;
  constructor(private readonly owner: NativeConnection, openOther: () => Promise<NativeConnection>, private readonly filenameIsDestination = true) {
    this.ready = this.owner.exclusive(async () => {
      const other = await openOther();
      const source = filenameIsDestination ? this.owner : other, destination = filenameIsDestination ? other : this.owner;
      if(!filenameIsDestination)this.owner.beginBackupDestination();
      try {
        const handle: unknown = source.api.backupInit(destination.handle, 'main', source.handle, 'main');
        if (handle == null) throw new NativeSqliteError(source.api.extended(destination.handle), 'backup_init');
        this.owner.backups.add(this);
        return {other, handle};
      } catch (cause) {
        if(!filenameIsDestination)this.owner.endBackupDestination();
        try {await other.close();} catch (cleanup) {throw new AggregateError([cause, cleanup], 'SQLITE_BACKUP_OPEN_CLEANUP_FAILED', {cause});}
        throw cause;
      }
    });
    // The caller observes the original result through step/finish, even if it
    // starts another operation before awaiting this initialization.
    this.ready.catch(() => undefined);
  }
  step(pages: number): Promise<boolean> {
    return this.owner.exclusive(async () => {
      if (this.finishing !== undefined) throw new NativeSqliteError(21, 'backup_finished');
      if (!Number.isInteger(pages) || pages === 0 || pages < -1 || pages > 2147483647) throw new RangeError('SQLITE_BACKUP_PAGES_INVALID');
      if (this.done) return true;
      const {other, handle} = await this.ready;
      const status = await asynchronous(this.owner.api.backupStep, [handle, pages]);
      if (status === 101) return this.done = true;
      if (status !== 0) throw new NativeSqliteError(status, 'backup_step');
      // The peer owns the physical destination file. Reconcile it after each
      // bounded step so an extent account observes backup growth through the
      // same owner that opened the destination.
      await (this.filenameIsDestination ? other : this.owner).observeExtent();
      return false;
    },true);
  }
  finish(): Promise<void> {return this.finishing ?? this.owner.finalized(() => this.physicalFinish(),true);}
  /** Connection shutdown drains admitted backup work before calling this. */
  physicalFinish(): Promise<void> {return this.finishing ??= this.release();}
  private async release(): Promise<void> {
    const {other, handle} = await this.ready;
    const errors: unknown[] = [];let released=false;
    try {
      const status = await asynchronous(this.owner.api.backupFinish, [handle]);
      released=true;
      if (status !== 0) errors.push(new NativeSqliteError(status, 'backup_finish'));
      try {await (this.filenameIsDestination ? other : this.owner).observeExtent();} catch (cause) {errors.push(cause);}
    } catch (cause) {errors.push(cause);}
    // No destination API is used between backup_init and backup_finish.
    if(released&&!this.filenameIsDestination)this.owner.endBackupDestination();
    this.owner.backups.delete(this);
    try {await other.close();} catch (cause) {errors.push(cause);}
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, 'SQLITE_BACKUP_CLEANUP_FAILED', {cause: errors[0]});
  }
  [Symbol.asyncDispose](): Promise<void> {return this.finish();}
}
