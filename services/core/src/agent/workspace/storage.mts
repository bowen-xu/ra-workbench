// Original workspace/storage.rs, c54f796: every child operation stays relative to the open no-follow Directory owner.
import { constants, type BigIntStats } from 'node:fs';
import koffi from 'koffi';
import { validatePath } from '@research-assistant/agent-core/workspace';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { Directory, NativeFile, readBoundedFile } from '../instructions/directory.mts';
import { LeaseError } from '../workspace.mts';

let api: ReturnType<typeof load> | undefined;

function load() {
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    throw new LeaseError('Unavailable');
  }
  const library = koffi.load(process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6');
  return {
    mkdirat: library.func('int mkdirat(int dirfd,const char *path,unsigned int mode)'),
    openat: library.func('int openat(int dirfd,const char *path,int flags,...)'),
    unlinkat: library.func('int unlinkat(int dirfd,const char *path,int flags)'),
    flock: library.func('int flock(int fd,int operation)'),
    linkat: library.func('int linkat(int olddirfd,const char *oldpath,int newdirfd,const char *newpath,int flags)'),
  };
}
const native = () => api ??= load();

export function systemError(): never {
  const errno = koffi.errno();
  throw Object.assign(new Error(`Unix descriptor operation failed (${errno})`), { errno, code: Object.entries(koffi.os.errno).find(([, value]) => value === errno)?.[0] });
}
export const wouldBlock = (cause: unknown): boolean => cause !== null && typeof cause === 'object' && 'code' in cause && (cause.code === 'EAGAIN' || cause.code === 'EWOULDBLOCK');
export const cloexec = () => process.platform === 'darwin' ? 0x1000000 : 0x80000;
const cstring = (name: string | Buffer): string | Buffer => Buffer.isBuffer(name) ? Buffer.concat([name, Buffer.from([0])]) : name;

export async function sync(directory: Directory): Promise<void> {
  try {
    await directory.sync();
  } catch {
    throw new LeaseError('Unavailable');
  }
}

export async function createDirectory(parent: Directory, name: string): Promise<Directory> {
  if (native().mkdirat(parent.fileDescriptor(), name, 0o700) < 0) {
    throw new LeaseError(koffi.errno() === koffi.os.errno.EEXIST ? 'Conflict' : 'Unavailable');
  }
  await sync(parent);
  try {
    return await parent.child(name);
  } catch (cause) {
    throw LeaseError.from(cause);
  }
}

export function openAt(parent: Directory, name: string | Buffer, flags: number, mode: number): NativeFile {
  const ffi = native();
  const fd = flags & constants.O_CREAT ? ffi.openat(parent.fileDescriptor(), cstring(name), flags, 'unsigned int', mode) : ffi.openat(parent.fileDescriptor(), cstring(name), flags);
  if (fd < 0)
    systemError();
  return new NativeFile(fd);
}

export async function writeAll(file: NativeFile, bytes: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < bytes.length) {
    const { bytesWritten } = await file.write(bytes, offset, bytes.length - offset, null);
    if (bytesWritten === 0)
      throw new Error('WriteZero');
    offset += bytesWritten;
  }
}

export async function createFile(parent: Directory, name: string, bytes: Uint8Array, executable: boolean): Promise<NativeFile> {
  let file;
  try {
    file = openAt(parent, name, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | cloexec(), executable ? 0o700 : 0o600);
  } catch {
    throw new LeaseError('Conflict');
  }
  try {
    await writeAll(file, bytes);
    await file.sync();
    await sync(parent);
    return file;
  } catch (cause) {
    await file.close();
    throw LeaseError.from(cause);
  }
}

export async function readAtMost(file: NativeFile, max: bigint): Promise<Uint8Array> {
  let remaining = max;
  const chunks: Buffer[] = [];
  while (remaining > 0n) {
    const buffer = Buffer.alloc(Number(remaining > 65536n ? 65536n : remaining));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
    if (bytesRead === 0)
      break;
    chunks.push(buffer.subarray(0, bytesRead));
    remaining -= BigInt(bytesRead);
  }
  return Buffer.concat(chunks);
}

export async function readFile(parent: Directory, name: string, max: bigint): Promise<Uint8Array> {
  let file;
  try {
    file = await parent.configFile(name);
    if (file === null)
      throw new LeaseError('Incomplete');
    if ((await file.stat({ bigint: true }) as BigIntStats).size > max) {
      throw new LeaseError('Budget');
    }
    const bytes = await readAtMost(file, max + 1n);
    if (BigInt(bytes.length) > max)
      throw new LeaseError('Budget');
    return bytes;
  } catch (cause) {
    throw LeaseError.from(cause);
  } finally {
    await file?.close();
  }
}
export type Kind = 'File' | 'Directory' | 'Other';

export async function entries(parent: Directory, budget: {
  value: number;
}): Promise<readonly (readonly [Buffer, Kind])[]> {
  try {
    const entries = await parent.entriesNoFollow(budget);
    return entries.sort((a, b) => Buffer.compare(a[0], b[0]));
  } catch (cause) {
    throw LeaseError.from(cause);
  }
}

export async function writePath(root: Directory, path: string, bytes: Uint8Array, executable: boolean): Promise<void> {
  let directory: Directory | undefined;
  try {
    validatePath(path);
    const parts = path.split('/'), name = parts.at(-1);
    if (name === undefined)
      throw new LeaseError('Invalid');
    let opened = await root.child('.');
    directory = opened;
    for (const part of parts.slice(0, -1)) {
      const next: Directory = await opened.optionalChild(part) ?? await createDirectory(opened, part);
      await opened.close();
      opened = next;
      directory = opened;
    }
    await (await createFile(opened, name, bytes, executable)).close();
  } catch (cause) {
    throw LeaseError.from(cause);
  } finally {
    await directory?.close();
  }
}

async function parentOf(root: Directory, path: string, optional: boolean): Promise<readonly [Directory, string] | null> {
  validatePath(path);
  const parts = path.split('/'), name = parts.at(-1);
  if (name === undefined)
    throw new LeaseError('Invalid');
  let directory = await root.child('.');
  try {
    for (const part of parts.slice(0, -1)) {
      const next = optional ? await directory.optionalChild(part) : await directory.child(part);
      if (next === null) {
        await directory.close();
        return null;
      }
      await directory.close();
      directory = next;
      if ((await directory.identity())[0] !== (await root.identity())[0]) {
        throw new LeaseError('Invalid');
      }
    }
    return [directory, name];
  } catch (cause) {
    await directory.close();
    throw cause;
  }
}

export async function replaceFile(root: Directory, path: string, bytes: Uint8Array, _executable: boolean): Promise<void> {
  let parent: Directory | undefined;
  let file: NativeFile | undefined;
  try {
    const pair = await parentOf(root, path, false);
    if (pair === null)
      throw new LeaseError('Invalid');
    [parent] = pair;
    try {
      file = openAt(parent, pair[1], constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW | cloexec(), 0);
    } catch {
      throw new LeaseError('Conflict');
    }
    await writeAll(file, bytes);
    await file.sync();
    await sync(parent);
  } catch (cause) {
    throw LeaseError.from(cause);
  } finally {
    await file?.close();
    await parent?.close();
  }
}

export function unlinkAt(parent: Directory, name: string | Buffer, directory = false): void {
  if (native().unlinkat(parent.fileDescriptor(), cstring(name), directory ? (process.platform === 'darwin' ? 0x80 : 0x200) : 0) < 0) {
    systemError();
  }
}

export async function removeFile(root: Directory, path: string): Promise<void> {
  let parent: Directory | undefined;
  try {
    const pair = await parentOf(root, path, false);
    if (pair === null)
      throw new LeaseError('Invalid');
    [parent] = pair;
    try {
      unlinkAt(parent, pair[1]);
    } catch {
      throw new LeaseError('Conflict');
    }
    await sync(parent);
  } catch (cause) {
    throw LeaseError.from(cause);
  } finally {
    await parent?.close();
  }
}

export async function readPath(root: Directory, path: string, max: bigint): Promise<Uint8Array | null> {
  let parent: Directory | undefined;
  let file: NativeFile | null | undefined;
  try {
    const pair = await parentOf(root, path, true);
    if (pair === null)
      return null;
    [parent] = pair;
    file = await parent.configFile(pair[1]);
    if (file === null)
      return null;
    const metadata = await file.stat({ bigint: true }) as BigIntStats;
    if (!metadata.isFile())
      throw new LeaseError('Invalid');
    if (metadata.size > max)
      throw new LeaseError('Budget');
    const bytes = await readAtMost(file, max + 1n);
    if (BigInt(bytes.length) > max)
      throw new LeaseError('Budget');
    return bytes;
  } catch (cause) {
    throw LeaseError.from(cause);
  } finally {
    await file?.close();
    await parent?.close();
  }
}

export async function sameChild(parent: Directory, name: Buffer, child: Directory): Promise<void> {
  let actual;
  try {
    actual = await parent.optionalChild(name);
    if (actual === null || !ownedValueEqual(await actual.identity(), await child.identity())) {
      throw new LeaseError('Conflict');
    }
  } catch (cause) {
    throw LeaseError.from(cause);
  } finally {
    await actual?.close();
  }
}

export async function unlinkFile(parent: Directory, name: Buffer): Promise<void> {
  try {
    unlinkAt(parent, name);
  } catch {
    throw new LeaseError('Unavailable');
  }
}

export async function removeTree(parent: Directory, name: Buffer, budget: {
  value: number;
}, depth: number): Promise<void> {
  if (depth > 64)
    throw new LeaseError('Budget');
  let child;
  try {
    child = await parent.child(name);
    if ((await child.identity())[0] !== (await parent.identity())[0]) {
      throw new LeaseError('Invalid');
    }
    for (const [name, kind] of await entries(child, budget)) {
      if (kind === 'Directory') {
        await removeTree(child, name, budget, depth + 1);
      } else {
        await unlinkFile(child, name);
      }
    }
    await sameChild(parent, name, child);
    unlinkAt(parent, name, true);
    await sync(parent);
  } catch (cause) {
    throw LeaseError.from(cause);
  } finally {
    await child?.close();
  }
}

export async function tryLockExclusive(file: NativeFile): Promise<void> {
  if (native().flock(file.fd, 2 | 4) < 0)
    systemError();
}

export async function unlock(file: NativeFile): Promise<void> {
  if (native().flock(file.fd, 8) < 0)
    systemError();
}

export function linkAt(directory: Directory, from: string, to: string): void {
  if (native().linkat(directory.fileDescriptor(), from, directory.fileDescriptor(), to, 0) < 0) {
    systemError();
  }
}
