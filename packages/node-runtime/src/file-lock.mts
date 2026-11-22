import {Worker} from 'node:worker_threads';
import type {FileHandle} from 'node:fs/promises';
import koffi from 'koffi';
import {getSystemErrorMessage, getSystemErrorName} from 'node:util';

export type LockMode = 'exclusive' | 'shared';
export type LockOperation = LockMode | 'unlock';
let native: ReturnType<typeof load> | undefined;
const supervised = new Set<Promise<unknown>>();
function supervise<T>(operation: Promise<T>): Promise<T> {
  supervised.add(operation);
  void operation.then(() => {supervised.delete(operation);}, () => {supervised.delete(operation);});
  return operation;
}

/** Explicit process-runtime boundary; never implicitly drains other stores. */
export async function drainFileLocks(): Promise<void> {
  while (supervised.size !== 0) await Promise.allSettled([...supervised]);
}
function load() {
  if (process.platform === 'win32') {
    // Node exposes CRT descriptors while Win32 locking consumes HANDLEs. Keep
    // the conversion and LockFileEx calls in this one Koffi-owned producer so
    // consumers retain the same descriptor/worker contract on Windows.
    const crt = koffi.load('ucrtbase.dll'), kernel = koffi.load('kernel32.dll');
    return {platform: 'windows' as const,
      getOsfHandle: crt.func('intptr_t _get_osfhandle(int fd)'),
      lockFileEx: kernel.func('__stdcall bool LockFileEx(void *hFile, uint32_t flags, uint32_t reserved, uint32_t low, uint32_t high, void *overlapped)'),
      unlockFileEx: kernel.func('__stdcall bool UnlockFileEx(void *hFile, uint32_t reserved, uint32_t low, uint32_t high, void *overlapped)'),
      getLastError: kernel.func('__stdcall uint32_t GetLastError()')};
  }
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    throw Object.assign(new Error('Unsupported file-lock platform.'), {code: 'ERR_FILE_LOCK_PLATFORM_UNSUPPORTED'});
  }
  // The current process resolves its actual libc (including Linux libc
  // variants); no private Agent binding or compiled project wrapper is used.
  const library = koffi.load(null);
  return {platform: 'posix' as const, library, flock: library.func('int flock(int fd, int operation)')};
}

/** Return the syscall thread's original errno, with no async callback crossing. */
export function flockErrno(fd: number, mode: LockOperation, nonBlocking: boolean): number {
  const api = native ??= load();
  if (api.platform === 'windows') return windowsErrno(api, fd, mode, nonBlocking);
  const result: unknown = api.flock(fd, (mode === 'unlock' ? 8 : mode === 'exclusive' ? 2 : 1) | (nonBlocking ? 4 : 0));
  const errno = result === -1 ? koffi.errno() : 0;
  if (result === 0) return 0;
  if (result !== -1 || !Number.isInteger(errno) || errno <= 0 || errno > 2147483647) {
    throw Object.assign(new Error('flock returned an invalid native result.'), {code: 'ERR_FILE_LOCK_NATIVE_RESULT'});
  }
  return errno;
}

export function syscallError(errno: number): NodeJS.ErrnoException {
  const code = getSystemErrorName(-errno);
  return Object.assign(new Error(`${code}: ${getSystemErrorMessage(-errno)}, flock`), {code, errno: -errno, syscall: 'flock'});
}

function windowsErrno(api: Extract<ReturnType<typeof load>, {readonly platform: 'windows'}>, fd: number, mode: LockOperation, nonBlocking: boolean): number {
  const handle = api.getOsfHandle(fd);
  if (handle === -1 || handle === -1n) return 9; // EBADF
  const overlapped = Buffer.alloc(32), flags = (mode === 'exclusive' ? 2 : 0) | (nonBlocking ? 1 : 0);
  const ok = mode === 'unlock'
    ? api.unlockFileEx(handle, 0, 0xffffffff, 0xffffffff, overlapped)
    : api.lockFileEx(handle, flags, 0, 0xffffffff, 0xffffffff, overlapped);
  if (ok) return 0;
  const error = Number(api.getLastError());
  // Win32's sharing collision is the same public non-blocking contract as
  // EAGAIN/EWOULDBLOCK on POSIX; map the other common descriptor failures too.
  return error === 33 ? 11 : error === 5 ? 13 : error === 6 ? 9 : error === 87 ? 22 : error;
}

/** One bounded blocking acquisition; this owner never terminates a live syscall. */
async function runLockInWorker(fd: number, mode: LockMode): Promise<number> {
  const extension = import.meta.url.endsWith('.mts') ? '.mts' : '.mjs';
  // This finite file entry needs only source TypeScript transformation. Eval
  // directives and the test runner's normalized process flags are not valid
  // explicit Worker options and must not replace the worker file entry.
  const execArgv = extension === '.mts' ? ['--experimental-transform-types'] : [];
  const worker = new Worker(new URL(`./file-lock.worker${extension}`, import.meta.url), {
    workerData: {fd, mode}, trackUnmanagedFds: false, execArgv,
  });
  let result: number | undefined;
  let failure: Error | undefined;
  const onMessage = (message: unknown): void => {
    if (message !== null && typeof message === 'object' && 'errno' in message
      && typeof message.errno === 'number' && Number.isInteger(message.errno) && message.errno >= 0 && message.errno <= 2147483647) {
      result = message.errno;
    } else failure = Object.assign(new Error('File-lock worker returned an invalid result.'), {code: 'ERR_FILE_LOCK_WORKER_PROTOCOL'});
  };
  const onError = (error: Error): void => { failure = error; };
  worker.once('message', onMessage);
  worker.once('error', onError);
  try {
    return await new Promise<number>((resolve, reject) => worker.once('exit', code => {
      if (failure !== undefined) reject(failure);
      else if (code !== 0 || result === undefined) reject(Object.assign(new Error(`File-lock worker exited without a confirmed result (${code}).`), {code: 'ERR_FILE_LOCK_WORKER_EXIT'}));
      else resolve(result);
    }));
  } finally {
    worker.removeListener('message', onMessage);
    worker.removeListener('error', onError);
  }
}

export function lockInWorker(fd: number, mode: LockMode): Promise<number> {
  return supervise(runLockInWorker(fd, mode));
}

/** Original descriptor locks: waits are isolated; try/unlock never block the event loop. */
export async function lockDescriptor(fd: number, mode: LockOperation, nonBlocking = false): Promise<void> {
  const errno = nonBlocking || mode === 'unlock' ? flockErrno(fd, mode, nonBlocking) : await lockInWorker(fd, mode);
  if (errno !== 0) throw syscallError(errno);
}

/**
 * Own a started open/acquisition until delivery or confirmed disposal. Dropping
 * the Rust caller detached spawn_blocking; caller cancellation here likewise
 * never closes a descriptor still used by its supervised native worker.
 */
export function acquireOwnedFileLock(opening: Promise<FileHandle>, mode: LockMode, nonBlocking = false, signal?: AbortSignal): Promise<FileHandle> {
  return new Promise<FileHandle>((resolve, reject) => {
    let callerSettled = false, abandoned = false;
    const detach = (): void => signal?.removeEventListener('abort', cancel);
    const cancel = (): void => {
      if (callerSettled || signal === undefined) return;
      callerSettled = true; abandoned = true; detach(); reject(signal.reason);
    };
    signal?.addEventListener('abort', cancel, {once: true});
    if (signal?.aborted) cancel();
    const driver = (async (): Promise<void> => {
      let file: FileHandle | undefined, closed = false;
      const closeOwned = async (): Promise<void> => {
        if (file === undefined || closed) return;
        closed = true;
        try {await file.close();} catch { /* Original File Drop does not replace the operation cause. */ }
      };
      try {
        file = await opening;
        await lockDescriptor(file.fd, mode, nonBlocking);
        if (!abandoned) {
          callerSettled = true; detach(); resolve(file);
          file = undefined; // Ownership is delivered to exactly one FileLock.
        }
      } catch (cause) {
        await closeOwned();
        if (!callerSettled) {callerSettled = true; detach(); reject(cause);}
      } finally {
        await closeOwned();
        detach();
      }
    })();
    // The supervisor retains this driver, its FileHandle and worker even if
    // the caller has already cancelled and released its result Promise.
    supervise(driver);
  });
}
