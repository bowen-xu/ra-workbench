/** Real Node platform owner for the benchmark's finite OS/SQLite probes. */
import koffi from 'koffi';
import type {Connection} from '../../../services/core/src/storage/connection.mts';

const statements = new Map<bigint, Uint8Array>();
let nextStatement = 1n;

function bytes(sql: string): Uint8Array {return new TextEncoder().encode(sql);}

export const platform = {
  installStatementTrace(db: Connection, callback: (statement: bigint) => number): number {
    const value = db as unknown as {on?: (event: string, listener: (sql: string) => void) => unknown};
    if (typeof value.on !== 'function') return 1;
    value.on('trace', (sql: string) => {const id = nextStatement++; statements.set(id, bytes(sql)); callback(id);});
    return 0;
  },
  statementSql(statement: bigint): Uint8Array | null {return statements.get(statement) ?? null;},
  cacheWriteStatus(db: Connection): {code: number; current: number; high: number} {
    try {
      const status = (db as unknown as {status: (name: string) => {current: number; highwater: number}}).status('cacheWrite');
      return {code: 0, current: status.current, high: status.highwater};
    } catch {return {code: 1, current: 0, high: 0};}
  },
  procPidRusageV4(pid: number): {code: number; ri_diskio_byteswritten: bigint; ri_diskio_bytesread: bigint; ri_resident_size: bigint} {
    if (process.platform !== 'darwin') return {code: 1, ri_diskio_byteswritten: 0n, ri_diskio_bytesread: 0n, ri_resident_size: 0n};
    const buffer = Buffer.alloc(176); let library: ReturnType<typeof koffi.load> | undefined;
    try {
      library = koffi.load('/usr/lib/libproc.dylib');
      const query = library.func('int proc_pid_rusage(int pid, int flavor, void *buffer)');
      const code = Number(query(pid, 2, buffer));
      return {code, ri_diskio_byteswritten: buffer.readBigUInt64LE(152), ri_diskio_bytesread: buffer.readBigUInt64LE(144), ri_resident_size: buffer.readBigUInt64LE(64)};
    } catch {return {code: 1, ri_diskio_byteswritten: 0n, ri_diskio_bytesread: 0n, ri_resident_size: 0n};}
    finally {library?.unload();}
  },
  getrusageSelf(): {code: number; ru_utime: {tv_sec: bigint; tv_usec: bigint}; ru_stime: {tv_sec: bigint; tv_usec: bigint}} {
    try {
      const usage = process.resourceUsage();
      const split = (microseconds: number) => {const value = BigInt(Math.max(0, Math.trunc(microseconds))); return {tv_sec: value / 1_000_000n, tv_usec: value % 1_000_000n};};
      return {code: 0, ru_utime: split(usage.userCPUTime), ru_stime: split(usage.systemCPUTime)};
    } catch {return {code: 1, ru_utime: {tv_sec: 0n, tv_usec: 0n}, ru_stime: {tv_sec: 0n, tv_usec: 0n}};}
  },
};
