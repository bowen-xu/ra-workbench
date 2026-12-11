// Original Codex-derived explicit offline SBPL grants; failure never falls back to unsandboxed execution.
import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, dirname, sep } from 'node:path';
import { ProcessError, validateProcessSpec, type ProcessSpec } from '../process.mts';
import { Directory } from '../instructions/directory.mts';
import { BASE } from './seatbelt-profile.mts';

export interface OfflineSandboxPaths {
  work: string;
  readOnly: readonly string[];
  protected: readonly string[];
  allowSystemMetadata: boolean;
}

async function canonical(path: string) {
  if (!isAbsolute(path) || await realpath(path) !== path) {
    throw new ProcessError('Invalid');
  }
  try {
    await using directory = await Directory.root(path);
  } catch {
    throw new ProcessError('Invalid');
  }
}

function starts(path: string, root: string) {
  const below = relative(root, path);
  return below === '' || below !== '..' && !below.startsWith('..' + sep) && !isAbsolute(below);
}

function overlap(a: string, b: string) {
  return starts(a, b) || starts(b, a);
}

async function validateProtected(path: string) {
  if (!isAbsolute(path) || path.split('/').some(part => part === '.' || part === '..')) {
    throw new ProcessError('Invalid');
  }
  for (let ancestor = path;; ancestor = dirname(ancestor)) {
    try {
      if (await realpath(ancestor) !== ancestor)
        throw new ProcessError('Invalid');
      return;
    } catch (cause) {
      if (cause instanceof ProcessError)
        throw cause;
      if ((cause as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw ProcessError.fromIo(cause);
      }
    }
    if (dirname(ancestor) === ancestor)
      break;
  }
  throw new ProcessError('Invalid');
}
const RUNTIME_ROOTS = ['/bin', '/sbin', '/usr/bin', '/usr/sbin', '/usr/lib', '/usr/libexec', '/System/Library'];
const RUNTIME_FILES = ['/private/var/select/sh', '/private/etc/ssl/openssl.cnf'];

export async function prepareOfflineSandbox(command: ProcessSpec, paths: OfflineSandboxPaths): Promise<ProcessSpec> {
  if (process.platform !== 'darwin')
    throw new ProcessError('Unsupported');
  validateProcessSpec(command);
  if (paths.readOnly.length > 32 || paths.protected.length === 0 || paths.protected.length > 64) {
    throw new ProcessError('Invalid');
  }
  await canonical(paths.work);
  if (command.directory !== paths.work)
    throw new ProcessError('Invalid');
  for (const path of paths.readOnly)
    await canonical(path);
  for (const path of paths.protected) {
    await validateProtected(path);
    if (overlap(path, paths.work) || paths.readOnly.some(read => overlap(path, read)) || [...RUNTIME_ROOTS, ...RUNTIME_FILES].some(read => overlap(path, read))) {
      throw new ProcessError('Invalid');
    }
  }
  const allowed = ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'NO_COLOR'];
  if ([...command.environment.keys()].some(key => !allowed.includes(key))) {
    throw new ProcessError('Invalid');
  }
  const environment = new Map(command.environment);
  environment.set('HOME', paths.work);
  environment.set('TMPDIR', paths.work);
  let profile = BASE;
  if (paths.allowSystemMetadata)
    profile += '\n(allow sysctl-read)';
  const arguments_: (string | Uint8Array)[] = ['-D', `WORK=${paths.work}`];
  for (let index = 0; index < paths.readOnly.length; index++) {
    profile += `\n(allow file-read* file-map-executable (subpath (param "READ_${index}")))`;
    arguments_.push('-D', `READ_${index}=${paths.readOnly[index]}`);
  }
  for (let index = 0; index < paths.protected.length; index++) {
    profile += `\n(deny file-read* file-write* file-map-executable (subpath (param "PROTECTED_${index}")))`;
    arguments_.push('-D', `PROTECTED_${index}=${paths.protected[index]}`);
  }
  arguments_.push('-p', profile, '--', command.program, ...command.arguments);
  return {
    ...command,
    program: '/usr/bin/sandbox-exec',
    arguments: arguments_,
    environment,
  };
}
