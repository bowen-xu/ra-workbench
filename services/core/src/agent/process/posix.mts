// libc physical substrate for the original child-only setup. No project-owned native code is compiled.
import koffi from 'koffi';
import { constants } from 'node:fs';
import { ProcessError } from '../process.mts';

let loaded: ReturnType<typeof load> | undefined;

function load() {
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    throw new ProcessError('Unsupported');
  }
  const library = koffi.load(process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6');
  const declare = (signature: string) => library.func(signature);
  return {
    library,
    pipe: declare('int pipe(int *fds)'),
    close: declare('int close(int fd)'),
    fcntl: declare('int fcntl(int fd, int command, ...)'),
    read: declare('long read(int fd, void *bytes, unsigned long length)'),
    write: declare('long write(int fd, const void *bytes, unsigned long length)'),
    waitpid: declare('int waitpid(int pid, int *status, int flags)'),
    kill: declare('int kill(int pid, int signal)'),
    ioctl: declare('int ioctl(int fd, unsigned long request, ...)'),
    openpty: declare('int openpty(int *master, int *slave, char *name, const void *termios, const void *winsize)'),
    ptsname: declare('const char *ptsname(int fd)'),
    spawn: declare('int posix_spawn(int *pid, const char *path, const void *actions, const void *attributes, const char **argv, const char **envp)'),
    actionsInit: declare('int posix_spawn_file_actions_init(void *actions)'),
    actionsDestroy: declare('int posix_spawn_file_actions_destroy(void *actions)'),
    dup2: declare('int posix_spawn_file_actions_adddup2(void *actions, int source, int target)'),
    addClose: declare('int posix_spawn_file_actions_addclose(void *actions, int fd)'),
    addOpen: declare('int posix_spawn_file_actions_addopen(void *actions, int fd, const char *path, int flags, unsigned int mode)'),
    chdir: declare('int posix_spawn_file_actions_addchdir_np(void *actions, const char *path)'),
    attrInit: declare('int posix_spawnattr_init(void *attributes)'),
    attrDestroy: declare('int posix_spawnattr_destroy(void *attributes)'),
    setFlags: declare('int posix_spawnattr_setflags(void *attributes, short flags)'),
    setSigMask: declare('int posix_spawnattr_setsigmask(void *attributes, const void *mask)'),
    setSigDefault: declare('int posix_spawnattr_setsigdefault(void *attributes, const void *mask)'),
    sigemptyset: declare('int sigemptyset(void *mask)'),
    sigaddset: declare('int sigaddset(void *mask, int signal)'),
  };
}

export function posix() {
  return loaded ??= load();
}
export const CLOEXEC = process.platform === 'darwin' ? 0x1000000 : 0x80000;

export function osError(errno = koffi.errno()) {
  return Object.assign(new Error('native process operation failed'), {
    errno,
    code: Object.entries(koffi.os.errno).find(([, number]) => number === errno)?.[0],
  });
}

export function checked(result: number) {
  if (result < 0)
    throw osError();
  return result;
}

export function statusChecked(result: number) {
  if (result !== 0)
    throw osError(result);
}

export function closeFd(fd: number) {
  if (fd >= 0)
    posix().close(fd);
}

export function setCloexec(fd: number) {
  const flags = checked(posix().fcntl(fd, 1));
  checked(posix().fcntl(fd, 2, 'int', flags | 1));
}

export function nonBlocking(fd: number) {
  const flags = checked(posix().fcntl(fd, 3));
  checked(posix().fcntl(fd, 4, 'int', flags | constants.O_NONBLOCK));
}

export function pipe() {
  const values = new Int32Array(2);
  checked(posix().pipe(values));
  try {
    setCloexec(values[0]!);
    setCloexec(values[1]!);
    return [values[0]!, values[1]!] as const;
  } catch (cause) {
    closeFd(values[0]!);
    closeFd(values[1]!);
    throw cause;
  }
}

export function readFd(fd: number, buffer: Uint8Array) {
  const count = posix().read(fd, buffer, buffer.length);
  if (count < 0) {
    const errno = koffi.errno();
    if (errno === koffi.os.errno.EAGAIN || errno === koffi.os.errno.EWOULDBLOCK) {
      return null;
    }
    throw osError(errno);
  }
  return count;
}

export function writeFd(fd: number, buffer: Uint8Array) {
  const count = posix().write(fd, buffer, buffer.length);
  if (count < 0) {
    const errno = koffi.errno();
    if (errno === koffi.os.errno.EAGAIN || errno === koffi.os.errno.EWOULDBLOCK) {
      return null;
    }
    throw osError(errno);
  }
  return count;
}
export const isErrno = (cause: unknown, name: string) => (cause as {
  errno?: number;
})?.errno === koffi.os.errno[name];
