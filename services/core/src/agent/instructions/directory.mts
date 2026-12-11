// Original instructions/directory.rs pinned Unix descriptors and no-follow openat traversal.
import * as fs from 'node:fs';
import { promisify } from 'node:util';
import { constants } from 'node:fs';
import koffi from 'koffi';
import { InstructionReadError } from '../instructions.mts';

const close = promisify(fs.close);
const fsync = promisify(fs.fsync);
const CLOEXEC = process.platform === 'darwin' ? 0x1000000 : 0x80000;
const native = () => {
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    throw new InstructionReadError('UnsupportedPlatform');
  }
  return api ??= load();
};
let api: ReturnType<typeof load> | undefined;

function load() {
  const library = koffi.load(process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6');
  return {
    open: library.func('int open(const char *path, int flags, ...)'),
    openat: library.func('int openat(int dirfd, const char *path, int flags, ...)'),
    renameat: library.func('int renameat(int olddirfd, const char *oldpath, int newdirfd, const char *newpath)'),
    fdopendir: library.func('void *fdopendir(int fd)'),
    readdir: library.func('void *readdir(void *dir)'),
    closedir: library.func('int closedir(void *dir)'),
    fstatat: library.func('int fstatat(int dirfd, const char *path, void *output, int flags)'),
  };
}

function unavailable(): never {
  const errno = koffi.errno();
  throw new InstructionReadError(errno === koffi.os.errno.ELOOP || errno === koffi.os.errno.ENOTDIR ? 'InvalidScope' : 'Unavailable');
}

function systemError(): never {
  const value = koffi.errno();
  const error = Object.assign(new Error(`Unix descriptor operation failed (${value})`), {
    errno: value,
    code: Object.entries(koffi.os.errno).find(([, code]) => code === value)?.[0],
  });
  throw error;
}

export class NativeFile implements AsyncDisposable {
  private closed = false;
  constructor(readonly fd: number) { }
  stat(options: {
    bigint: true;
  }): Promise<fs.BigIntStats>;
  stat(options?: {
    bigint?: false;
  }): Promise<fs.Stats>;
  stat(options: {
    bigint?: boolean;
  }): Promise<fs.Stats | fs.BigIntStats>;
  stat(options?: {
    bigint?: boolean;
  }): Promise<fs.Stats | fs.BigIntStats> {
    return new Promise((resolve, reject) => fs.fstat(this.fd, options ?? {}, (cause, value) => cause ? reject(cause) : resolve(value)));
  }
  read(buffer: Uint8Array, offset: number, length: number, position: number | null) {
    return new Promise<{
      bytesRead: number;
      buffer: Uint8Array;
    }>((resolve, reject) => fs.read(this.fd, buffer, offset, length, position, (cause, bytesRead) => cause ? reject(cause) : resolve({ bytesRead, buffer })));
  }
  write(buffer: Uint8Array, offset: number, length: number, position: number | null) {
    return new Promise<{
      bytesWritten: number;
      buffer: Uint8Array;
    }>((resolve, reject) => fs.write(this.fd, buffer, offset, length, position, (cause, bytesWritten) => cause ? reject(cause) : resolve({ bytesWritten, buffer })));
  }
  chmod(mode: number) {
    return new Promise<void>((resolve, reject) => fs.fchmod(this.fd, mode, error => error ? reject(error) : resolve()));
  }
  sync() {
    return fsync(this.fd);
  }
  async close() {
    if (!this.closed) {
      this.closed = true;
      await close(this.fd);
    }
  }
  [Symbol.asyncDispose]() {
    return this.close();
  }
}

export interface EntryBudget {
  value: number;
}
export type EntryKind = 'Directory' | 'File' | 'Other';

function cName(name: string | Buffer) {
  if (typeof name === 'string') {
    if (name.includes('\0'))
      throw new InstructionReadError('Unavailable');
    return name;
  }
  if (name.includes(0))
    throw new InstructionReadError('Unavailable');
  return Buffer.concat([name, Buffer.from([0])]);
}

export class Directory implements AsyncDisposable {
  private closed = false;
  private constructor(private readonly descriptor: number) { }
  static async root(path: string) {
    const ffi = native();
    const fd = ffi.open('/', constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | CLOEXEC);
    if (fd < 0)
      unavailable();
    let directory = new Directory(fd);
    try {
      for (const name of path.split('/')) {
        if (name === '')
          continue;
        if (name === '.' || name === '..')
          throw new InstructionReadError('InvalidScope');
        const child = await directory.child(name);
        await directory.close();
        directory = child;
      }
      return directory;
    } catch (cause) {
      await directory.close();
      throw cause;
    }
  }
  fileDescriptor() {
    return this.descriptor;
  }
  sync() {
    return fsync(this.descriptor);
  }
  async identity(): Promise<readonly [bigint, bigint]> {
    try {
      const metadata = await new Promise<fs.BigIntStats>((resolve, reject) => fs.fstat(this.descriptor, { bigint: true }, (cause, value) => cause ? reject(cause) : resolve(value)));
      return [metadata.dev, metadata.ino];
    } catch {
      unavailable();
    }
  }
  async child(part: string | Buffer) {
    try {
      const fd = native().openat(this.descriptor, cName(part), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | CLOEXEC);
      if (fd < 0)
        systemError();
      return new Directory(fd);
    } catch (cause) {
      if (cause instanceof InstructionReadError)
        throw cause;
      unavailable();
    }
  }
  async optionalChild(part: string | Buffer) {
    try {
      const fd = native().openat(this.descriptor, cName(part), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | CLOEXEC);
      if (fd < 0) {
        if (koffi.errno() === koffi.os.errno.ENOENT)
          return null;
        systemError();
      }
      return new Directory(fd);
    } catch (cause) {
      if (cause instanceof InstructionReadError)
        throw cause;
      unavailable();
    }
  }
  async statChildNoFollow(name: string | Buffer): Promise<{
    mode: number;
  }> {
    const output = Buffer.alloc(1024);
    if (native().fstatat(this.descriptor, cName(name), output, process.platform === 'darwin' ? 0x20 : 0x100) < 0) {
      systemError();
    }
    const darwin = process.platform === 'darwin';
    const offset = darwin ? 4 : process.arch === 'arm64' ? 16 : 24;
    return { mode: darwin ? output.readUInt16LE(offset) : output.readUInt32LE(offset) };
  }
  async entriesNoFollow(remainingEntries: EntryBudget): Promise<[Buffer, EntryKind][]> {
    const ffi = native();
    let descriptor = -1;
    let pointer: unknown = null;
    try {
      descriptor = ffi.openat(this.descriptor, '.', constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | CLOEXEC);
      if (descriptor < 0)
        systemError();
      pointer = ffi.fdopendir(descriptor);
      if (pointer === null)
        systemError();
      descriptor = -1;
      const values: [Buffer, EntryKind][] = [];
      for (;;) {
        koffi.errno(0);
        const entry = ffi.readdir(pointer);
        if (entry === null) {
          if (koffi.errno() !== 0)
            systemError();
          break;
        }
        const darwin = process.platform === 'darwin';
        const offset = darwin ? 21 : 19;
        const length = darwin ? koffi.decode(entry, 18, 'uint16_t') : 256;
        const bytes = Buffer.from(koffi.decode(entry, offset, 'uint8_t', length));
        const zero = bytes.indexOf(0);
        const name = Buffer.from(bytes.subarray(0, zero < 0 ? bytes.length : zero));
        if (name.equals(Buffer.from('.')) || name.equals(Buffer.from('..')))
          continue;
        if (remainingEntries.value === 0)
          throw new InstructionReadError('Budget');
        remainingEntries.value--;
        const { mode } = await this.statChildNoFollow(name);
        const type = mode & 0o170000;
        values.push([name, type === 0o040000 ? 'Directory' : type === 0o100000 ? 'File' : 'Other']);
      }
      return values.sort((a, b) => Buffer.compare(a[0], b[0]));
    } catch (cause) {
      if (cause instanceof InstructionReadError)
        throw cause;
      return unavailable();
    } finally {
      if (pointer !== null) {
        ffi.closedir(pointer);
      } else if (descriptor >= 0)
        await close(descriptor);
    }
  }
  async childDirectories(remainingEntries: EntryBudget): Promise<Buffer[]> {
    return (await this.entriesNoFollow(remainingEntries)).filter(([, kind]) => kind === 'Directory').map(([name]) => name);
  }
  file(name: string) {
    return this.readFile(name, false);
  }
  configFile(name: string) {
    return this.readFile(name, true);
  }
  private async readFile(name: string, strict: boolean) {
    const fd = native().openat(this.descriptor, cName(name), constants.O_RDONLY | constants.O_NOFOLLOW | CLOEXEC | constants.O_NONBLOCK);
    if (fd < 0) {
      if (koffi.errno() === koffi.os.errno.ENOENT)
        return null;
      unavailable();
    }
    const file = new NativeFile(fd);
    try {
      if (!(await file.stat()).isFile()) {
        await file.close();
        if (strict)
          throw new InstructionReadError('InvalidScope');
        return null;
      }
      return file;
    } catch (cause) {
      await file.close();
      if (cause instanceof InstructionReadError)
        throw cause;
      unavailable();
    }
  }
  /** Original system_documents direct openat owner; descriptor-relative and no-follow. */
  async openNew(name: string, mode = 0o600) {
    const fd = native().openat(this.descriptor, cName(name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | CLOEXEC, 'unsigned int', mode);
    if (fd < 0)
      systemError();
    return new NativeFile(fd);
  }
  async openLock(name: string, mode = 0o600) {
    const fd = native().openat(this.descriptor, cName(name), constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | CLOEXEC | constants.O_NONBLOCK, 'unsigned int', mode);
    if (fd < 0)
      systemError();
    return new NativeFile(fd);
  }
  async presentNoFollow(name: string | Buffer) {
    const output = Buffer.alloc(1024);
    if (native().fstatat(this.descriptor, cName(name), output, process.platform === 'darwin' ? 0x20 : 0x100) >= 0) {
      return true;
    }
    if (koffi.errno() === koffi.os.errno.ENOENT)
      return false;
    systemError();
  }
  async rename(from: string, to: string) {
    if (native().renameat(this.descriptor, cName(from), this.descriptor, cName(to)) < 0) {
      systemError();
    }
  }
  async close() {
    if (!this.closed) {
      this.closed = true;
      await close(this.descriptor);
    }
  }
  [Symbol.asyncDispose]() {
    return this.close();
  }
}

export async function readBoundedFile(file: NativeFile, limit: number | bigint) {
  const chunks: Buffer[] = [];
  let remaining = BigInt(limit);
  while (remaining > 0n) {
    const buffer = Buffer.alloc(Number(remaining < 65536n ? remaining : 65536n));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
    if (bytesRead === 0)
      break;
    chunks.push(buffer.subarray(0, bytesRead));
    remaining -= BigInt(bytesRead);
  }
  return Buffer.concat(chunks);
}
