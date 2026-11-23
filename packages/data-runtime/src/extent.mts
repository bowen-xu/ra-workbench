import {readdir, lstat} from 'node:fs/promises';
import path from 'node:path';

export interface ExtentUsage {readonly managedFileExtentBytes: bigint; readonly reservedBytes: bigint;
  readonly hardLimitBytes: bigint; readonly maintenanceReserveBytes: bigint; readonly managedFiles: number;}
export type ReservationKind = 'admission' | 'maintenance';
export class QuotaFailure extends Error {
  constructor(readonly used: bigint, readonly reserved: bigint, readonly requested: bigint, readonly limit: bigint) {
    super('log_extent_quota: used=' + used + ', reserved=' + reserved + ', requested=' + requested + ', limit=' + limit); this.name = 'QuotaFailure';
  }
}
const CONTROL_BYTES = 64n * 1024n;
interface FileInfo {extent: bigint; linked: boolean; leases: number;}
interface Reserved {bytes: bigint; kind: ReservationKind;}
/** Original Account ledger; all post-inventory transitions are atomic JS operations. */
export class Account {
  private readonly paths = new Map<string, bigint>();
  private readonly files = new Map<bigint, FileInfo>();
  private next = 1n;
  private used = 0n;
  private reservations = new Map<bigint, Reserved>();
  private nextReservation = 1n;
  private poisoned = false;
  private constructor(readonly hard: bigint, readonly maintenanceReserve: bigint) {}
  static async inventory(root: string, hard: bigint, maintenance: bigint): Promise<Account> {
    const account = new Account(hard, maintenance);
    let entries: string[];
    try {entries = await readdir(root);} catch (cause) {
      if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') entries = [];
      else throw cause;
    }
    for (const entry of entries) {
      const filename = path.join(root, entry); const metadata = await lstat(filename, {bigint: true});
      if (!metadata.isFile()) throw new Error('log extent inventory requires regular engine files');
      const key = account.next++; account.used += metadata.size;
      account.paths.set(filename, key); account.files.set(key, {extent: metadata.size, linked: true, leases: 0});
    }
    if (account.used + CONTROL_BYTES > hard) throw account.quota(account.used, hard);
    return account;
  }
  static async inventoryFiles(filenames: readonly string[], hard: bigint, maintenance: bigint): Promise<Account> {
    const account = new Account(hard, maintenance);
    for (const filename of new Set(filenames)) {
      let metadata;
      try {metadata = await lstat(filename, {bigint: true});}
      catch (cause) {
        if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') continue;
        throw cause;
      }
      if (!metadata.isFile()) throw new Error('log extent inventory requires regular engine files');
      const key = account.next++; account.used += metadata.size;
      account.paths.set(filename, key); account.files.set(key, {extent: metadata.size, linked: true, leases: 0});
    }
    if (account.used + CONTROL_BYTES > hard) throw account.quota(account.used, hard);
    return account;
  }
  usage(): ExtentUsage {
    this.ready(); return {managedFileExtentBytes: this.used, reservedBytes: CONTROL_BYTES + [...this.reservations.values()].reduce((total, reservation) => total + reservation.bytes, 0n),
      hardLimitBytes: this.hard, maintenanceReserveBytes: this.maintenanceReserve, managedFiles: this.files.size};
  }
  reserve(bytes: bigint, kind: ReservationKind): Reservation {
    this.ready();
    if (bytes < 0n) throw new RangeError('log extent reservation is negative');
    const limit = kind === 'admission' ? this.hard - this.maintenanceReserve : this.hard;
    if (this.used + CONTROL_BYTES + this.reservedBytes() + bytes > limit) throw this.quota(bytes, limit);
    const id = this.nextReservation++; this.reservations.set(id, {bytes, kind}); return new Reservation(this, id);
  }
  maintenance(): Reservation {
    const bytes = this.hard - this.usage().managedFileExtentBytes - CONTROL_BYTES - this.reservedBytes();
    return this.reserve(bytes < 0n ? 0n : bytes, 'maintenance');
  }
  acquire(filename: string, actual: bigint): FileLease {
    this.ready(); let key = this.paths.get(filename);
    if (key === undefined) {
      key = this.next++; this.paths.set(filename, key); this.files.set(key, {extent: 0n, linked: true, leases: 0});
    }
    this.grow(key, actual); this.info(key).leases++; return new FileLease(this, key);
  }
  unlink(filename: string): void {
    this.ready(); const key = this.paths.get(filename); if (key === undefined) return;
    this.paths.delete(filename); const info = this.info(key); info.linked = false;
    if (info.leases === 0) this.remove(key);
  }
  rename(from: string, to: string): void {
    this.assertRename(from, to); const key = this.paths.get(from); if (key === undefined) return;
    this.paths.delete(from);
    this.paths.set(to, key);
  }
  /** Validate a physical rename before its delegate mutates the filesystem. */
  assertRename(from: string, to: string): void {
    this.ready(); if (this.paths.has(to) && (!this.paths.has(from) || this.paths.get(from) !== this.paths.get(to))) {
      throw new Error('log extent rename replaced a tracked file');
    }
  }
  /** Reconcile a physically owned file without creating a caller lease. */
  observe(filename: string, actual: bigint): void {
    this.ready(); if (actual < 0n) throw new RangeError('log extent size is negative');
    let key = this.paths.get(filename);
    if (key === undefined) {key = this.next++; this.paths.set(filename, key); this.files.set(key, {extent: 0n, linked: true, leases: 0});}
    const current = this.info(key).extent;
    if (actual > current) this.grow(key, actual); else if (actual < current) this.truncate(key, actual);
  }
  grow(key: bigint, end: bigint): void {
    this.ready(); const old = this.info(key).extent; if (end <= old) return;
    const delta = end - old; const reserved = this.reservedBytes();
    const kind = [...this.reservations.values()].some(item => item.kind === 'admission') ? 'admission' : 'maintenance';
    let remaining = delta; const consumedBy: [bigint, bigint][] = [];
    for (const [id, reservation] of this.reservations) {
      if (remaining === 0n) break;
      const consumed = remaining < reservation.bytes ? remaining : reservation.bytes;
      remaining -= consumed; consumedBy.push([id, consumed]);
    }
    const consumed = delta - remaining, limit = kind === 'admission' ? this.hard - this.maintenanceReserve : this.hard;
    if (this.used + CONTROL_BYTES + delta + reserved - consumed > limit) throw this.quota(delta, limit);
    for (const [id, amount] of consumedBy) {const reservation = this.reservations.get(id); if (reservation === undefined) continue; if (reservation.bytes === amount) this.reservations.delete(id); else this.reservations.set(id, {...reservation, bytes: reservation.bytes - amount});}
    this.used += delta; this.info(key).extent = end;
  }
  truncate(key: bigint, end: bigint): void {
    this.ready(); const old = this.info(key).extent;
    if (end > old) {this.grow(key, end); return;}
    this.used -= old - end; this.info(key).extent = end;
  }
  releaseLease(key: bigint): void {
    if (this.poisoned) return;
    const info = this.files.get(key); if (!info) return;
    info.leases = Math.max(0, info.leases - 1); if (!info.linked && !info.leases) this.remove(key);
  }
  releaseReservation(id?: bigint): void {if (!this.poisoned) {if (id === undefined) this.reservations.clear(); else this.reservations.delete(id);}}
  private reservedBytes(): bigint {return [...this.reservations.values()].reduce((total, reservation) => total + reservation.bytes, 0n);}
  private remove(key: bigint): void {const info = this.files.get(key); if (info) {this.used -= info.extent; this.files.delete(key);}}
  private info(key: bigint): FileInfo {const info = this.files.get(key); if (!info) throw new Error('log extent account unavailable'); return info;}
  private ready(): void {if (this.poisoned) throw new Error('log extent account unavailable');}
  private quota(requested: bigint, limit: bigint): QuotaFailure {return new QuotaFailure(this.used, CONTROL_BYTES + this.reservedBytes(), requested, limit);}
}
export class FileLease {
  private references = 1;
  constructor(private readonly account: Account, private readonly key: bigint) {}
  grow(end: bigint): void {this.account.grow(this.key, end);}
  truncate(end: bigint): void {this.account.truncate(this.key, end);}
  retain(): FileLease {if (!this.references) throw new Error('log extent account unavailable'); this.references++; return this;}
  close(): void {if (this.references && --this.references === 0) this.account.releaseLease(this.key);}
}
export class Reservation {
  private closed = false;
  constructor(private readonly account: Account, private readonly id: bigint) {}
  close(): void {if (!this.closed) {this.closed = true; this.account.releaseReservation(this.id);}}
}
