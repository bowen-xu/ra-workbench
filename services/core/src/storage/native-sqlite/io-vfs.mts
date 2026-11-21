/** SQLite VFS shim over the selected library's actual default VFS. All callbacks
 * stay in the physical SQL worker; file storage and methods remain parent-owned.
 * ABI: sqlite3.h sqlite3_vfs v1..3 and sqlite3_io_methods v1..3. */
import {randomUUID} from 'node:crypto';
import koffi from 'koffi';

type Pointer = unknown;
interface Method {readonly name: string; readonly result: string; readonly args: readonly string[]; readonly version: number}
const method = (name: string, result: string, args: readonly string[], version = 1): Method => ({name, result, args, version});
const fileMethods = [
  method('xClose', 'int', []), method('xRead', 'int', ['void *', 'int', 'int64_t']),
  method('xWrite', 'int', ['void *', 'int', 'int64_t']), method('xTruncate', 'int', ['int64_t']),
  method('xSync', 'int', ['int']), method('xFileSize', 'int', ['void *']),
  method('xLock', 'int', ['int']), method('xUnlock', 'int', ['int']), method('xCheckReservedLock', 'int', ['void *']),
  method('xFileControl', 'int', ['int', 'void *']), method('xSectorSize', 'int', []), method('xDeviceCharacteristics', 'int', []),
  method('xShmMap', 'int', ['int', 'int', 'int', 'void *'], 2), method('xShmLock', 'int', ['int', 'int', 'int'], 2),
  method('xShmBarrier', 'void', [], 2), method('xShmUnmap', 'int', ['int'], 2),
  method('xFetch', 'int', ['int64_t', 'int', 'void *'], 3), method('xUnfetch', 'int', ['int64_t', 'void *'], 3),
];
const vfsMethods = [
  method('xOpen', 'int', ['void *', 'void *', 'int', 'void *']),
  method('xDelete', 'int', ['void *', 'int']), method('xAccess', 'int', ['void *', 'int', 'void *']),
  method('xFullPathname', 'int', ['void *', 'int', 'void *']), method('xDlOpen', 'void *', ['void *']),
  method('xDlError', 'void', ['int', 'void *']), method('xDlSym', 'void *', ['void *', 'void *']),
  method('xDlClose', 'void', ['void *']), method('xRandomness', 'int', ['int', 'void *']), method('xSleep', 'int', ['int']),
  method('xCurrentTime', 'int', ['void *']), method('xGetLastError', 'int', ['int', 'void *']),
  method('xCurrentTimeInt64', 'int', ['void *'], 2), method('xSetSystemCall', 'int', ['void *', 'void *'], 3),
  method('xGetSystemCall', 'void *', ['void *'], 3), method('xNextSystemCall', 'void *', ['void *'], 3),
];
const prototypes = new Map<Method, ReturnType<typeof koffi.proto>>();
for (const item of [...fileMethods, ...vfsMethods]) prototypes.set(item, koffi.proto(item.result, ['void *', ...item.args]));
const types = (prefix: Record<string, string>, methods: readonly Method[], version: number) =>
  koffi.struct({...prefix, ...Object.fromEntries(methods.filter(item => item.version <= version).map(item => [item.name, 'void *']))});
const fileTypes = [1, 2, 3].map(version => types({iVersion: 'int'}, fileMethods, version));
const vfsTypes = [1, 2, 3].map(version => types({iVersion: 'int', szOsFile: 'int', mxPathname: 'int', pNext: 'void *', zName: 'void *', pAppData: 'void *'}, vfsMethods, version));
const headerBytes = koffi.sizeof('void *');
function version(pointer: Pointer): number {
  const value: unknown = koffi.decode(pointer, 'int');
  if (value !== 1 && value !== 2 && value !== 3) throw new Error('SQLITE_IO_VFS_VERSION_UNSUPPORTED');
  return value;
}
function fields(pointer: Pointer, type: ReturnType<typeof koffi.struct>): Record<string, unknown> {
  const value: unknown = koffi.decode(pointer, type);
  if (typeof value !== 'object' || value === null) throw new Error('SQLITE_IO_VFS_LAYOUT_INVALID');
  return value as Record<string, unknown>;
}
interface File {readonly inner: Uint8Array; readonly methods: Record<string, unknown>}

/** Optional physical observation. Five uint64 counters are attempts/returned
 * bytes/errors for xWrite, and attempts/errors for xSync; not device traffic.
 * A distinct VFS name never changes the process default or another connection.
 * Dispose only after SQLite has closed every file and returned from close. */
export class IoVfs implements Disposable {
  readonly name = 'ra-io-' + randomUUID();
  private readonly library;
  private readonly parent: Pointer;
  private readonly parentFields: Record<string, unknown>;
  private readonly fileBytes: number;
  private readonly pointer: Pointer;
  private readonly namePointer: Pointer;
  private readonly callbacks: ReturnType<typeof koffi.register>[] = [];
  private readonly tables: Pointer[] = [];
  private readonly files = new Map<bigint, File>();
  private readonly tableCache = new Map<bigint, Pointer>();
  private readonly counts: BigUint64Array;
  private readonly unregister;
  private disposed = false;
  private registered = false;
  private fault: unknown;
  constructor(libraryPath: string, counters: SharedArrayBuffer) {
    if (!(counters instanceof SharedArrayBuffer) || counters.byteLength !== 40) throw new TypeError('SQLITE_IO_COUNTERS_INVALID');
    this.counts = new BigUint64Array(counters);
    this.library = koffi.load(libraryPath);
    this.parent = this.library.func('void *sqlite3_vfs_find(const char *name)')(null);
    if (this.parent == null) throw new Error('SQLITE_IO_VFS_PARENT_MISSING');
    const revision = version(this.parent), type = vfsTypes[revision - 1]!;
    this.parentFields = fields(this.parent, type);
    const size = this.parentFields.szOsFile;
    if (typeof size !== 'number' || !Number.isInteger(size) || size < headerBytes || size > 1048576) throw new Error('SQLITE_IO_VFS_FILE_SIZE_INVALID');
    this.fileBytes = size;
    this.pointer = koffi.alloc(type, 1);
    const name = Buffer.from(this.name + '\0'); this.namePointer = koffi.alloc('char', name.byteLength);
    this.unregister = this.library.func('int sqlite3_vfs_unregister(void *vfs)');
    try {
      koffi.encode(this.namePointer, koffi.array('uint8_t', name.byteLength), name);
      const copied: Record<string, unknown> = {...this.parentFields, pNext: null, zName: this.namePointer, szOsFile: size + headerBytes};
      for (const item of vfsMethods.filter(item => item.version <= revision)) {
        if (this.parentFields[item.name] == null) continue;
        copied[item.name] = this.callback(item, args => item.name === 'xOpen' ? this.open(args) : this.invoke(item, this.parentFields[item.name], this.parent, args.slice(1)));
      }
      koffi.encode(this.pointer, type, copied);
      if (this.library.func('int sqlite3_vfs_register(void *vfs, int makeDefault)')(this.pointer, 0) !== 0) throw new Error('SQLITE_IO_VFS_REGISTER_FAILED');
      this.registered = true;
    } catch (cause) {this[Symbol.dispose](); throw cause;}
  }
  takeFailure(): unknown {const cause = this.fault; this.fault = undefined; return cause;}
  private invoke(item: Method, pointer: Pointer, first: Pointer, rest: readonly unknown[]): unknown {
    return koffi.call(pointer, prototypes.get(item)!, first, ...rest);
  }
  private callback(item: Method, action: (args: readonly unknown[]) => unknown): Pointer {
    const pointer = koffi.register((...args: unknown[]) => {
      try {return action(args);} catch (cause) {
        this.fault ??= cause;
        if (item.result === 'void') return;
        if (item.result === 'void *') return null;
        return ['xSectorSize', 'xDeviceCharacteristics', 'xRandomness', 'xSleep'].includes(item.name) ? 0 : 10;
      }
    }, koffi.pointer(prototypes.get(item)!));
    this.callbacks.push(pointer); return pointer;
  }
  private open(args: readonly unknown[]): unknown {
    const file = args[2], address = koffi.address(file), inner = new Uint8Array(koffi.view(file, headerBytes + this.fileBytes), headerBytes);
    koffi.encode(file, 'void *', null);
    koffi.encode(inner, 'void *', null);
    const result = this.invoke(vfsMethods[0]!, this.parentFields.xOpen, this.parent, [args[1], inner, args[3], args[4]]);
    const pointer: Pointer = koffi.decode(inner, 'void *');
    if (pointer == null) return result;
    try {
      const revision = version(pointer), original = fields(pointer, fileTypes[revision - 1]!);
      this.files.set(address, {inner, methods: original});
      let table = this.tableCache.get(koffi.address(pointer));
      if (table === undefined) {
        const copied = {...original};
        for (const item of fileMethods.filter(item => item.version <= revision)) {
          if (original[item.name] == null) continue;
          copied[item.name] = this.callback(item, args => this.fileCall(item, args));
        }
        table = koffi.alloc(fileTypes[revision - 1]!, 1); this.tables.push(table);
        koffi.encode(table, fileTypes[revision - 1]!, copied); this.tableCache.set(koffi.address(pointer), table);
      }
      koffi.encode(file, 'void *', table); return result;
    } catch (cause) {
      // SQLite only sees our NULL header after a wrapper-setup failure. Close
      // the already-open parent file ourselves, including unknown ABI versions.
      const close: Pointer = koffi.decode(pointer, koffi.offsetof(fileTypes[0]!, 'xClose'), 'void *');
      try {
        const status = this.invoke(fileMethods[0]!, close, inner, []);
        if (status !== 0) throw new AggregateError([cause, new Error('SQLITE_IO_VFS_OPEN_CLOSE_FAILED')]);
      } finally {this.files.delete(address); koffi.encode(file, 'void *', null);}
      throw cause;
    }
  }
  private fileCall(item: Method, args: readonly unknown[]): unknown {
    const address = koffi.address(args[0]), file = this.files.get(address);
    if (file === undefined) throw new Error('SQLITE_IO_VFS_FILE_NOT_OWNED');
    const write = item.name === 'xWrite', sync = item.name === 'xSync';
    if (write) Atomics.add(this.counts, 0, 1n);
    if (sync) Atomics.add(this.counts, 3, 1n);
    let result: unknown;
    try {result = this.invoke(item, file.methods[item.name], file.inner, args.slice(1));}
    catch (cause) {if (write) Atomics.add(this.counts, 2, 1n); if (sync) Atomics.add(this.counts, 4, 1n); throw cause;}
    finally {if (item.name === 'xClose') this.files.delete(address);}
    if (write) Atomics.add(this.counts, result === 0 ? 1 : 2, result === 0 ? BigInt(Number(args[2])) : 1n);
    if (sync && result !== 0) Atomics.add(this.counts, 4, 1n);
    return result;
  }
  [Symbol.dispose](): void {
    if (this.disposed) return;
    if (this.files.size !== 0) throw new Error('SQLITE_IO_VFS_FILES_STILL_OWNED');
    if (this.registered && this.unregister(this.pointer) !== 0) throw new Error('SQLITE_IO_VFS_UNREGISTER_FAILED');
    this.disposed = true;
    for (const pointer of this.callbacks) koffi.unregister(pointer);
    for (const pointer of this.tables) koffi.free(pointer);
    koffi.free(this.namePointer); koffi.free(this.pointer);
  }
}
