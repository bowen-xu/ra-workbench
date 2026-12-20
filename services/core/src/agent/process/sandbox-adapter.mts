import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path, { basename, dirname, isAbsolute, relative, sep } from 'node:path';
import { ProcessError, validateProcessSpec, type ProcessSpec } from '../process.mts';
import { Directory } from '../instructions/directory.mts';
import { BASE } from './seatbelt-profile.mts';

export interface OfflineSandboxPaths {
  work: string;
  readOnly: readonly string[];
  protected: readonly string[];
  allowSystemMetadata: boolean;
}

export type SandboxDegradationCode =
  | 'macos_seatbelt_missing'
  | 'linux_bwrap_missing'
  | 'platform_offline_sandbox_unavailable';

export type SandboxCapability =
  | {
      readonly available: true;
      readonly platform: NodeJS.Platform;
      readonly mechanism: 'seatbelt' | 'bubblewrap';
      readonly binaryPath: string;
    }
  | {
      readonly available: false;
      readonly platform: NodeJS.Platform;
      readonly reasonCode: SandboxDegradationCode;
      readonly message: string;
    };

export interface OfflineBoundedProcessInput {
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly isolatedTempDir?: string | undefined;
  readonly writePaths?: readonly string[] | undefined;
  readonly readPaths?: readonly string[] | undefined;
  readonly allowCwdWrite?: boolean | undefined;
}

export interface OfflineBoundedProcessCommand {
  readonly program: string;
  readonly args: readonly string[];
}

export interface OfflineSandboxAdapter {
  readonly platform: NodeJS.Platform;
  probeCapability(): Promise<SandboxCapability>;
  prepareOfflineCommand(command: ProcessSpec, paths: OfflineSandboxPaths): Promise<ProcessSpec>;
  prepareOfflineBoundedProcess(input: OfflineBoundedProcessInput): Promise<OfflineBoundedProcessCommand>;
}

export type ExecutableProbe = (candidates: readonly string[]) => Promise<string | null>;

const ALLOWED_ENV_KEYS = ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'NO_COLOR', 'openin_any', 'openout_any', 'shell_escape'];
const MACOS_RUNTIME_ROOTS = ['/bin', '/sbin', '/usr/bin', '/usr/sbin', '/usr/lib', '/usr/libexec', '/System/Library'];
const MACOS_RUNTIME_FILES = ['/private/var/select/sh', '/private/etc/ssl/openssl.cnf'];
const MACOS_BOUNDED_READ_ROOTS = [
  '/bin',
  '/sbin',
  '/usr',
  '/System',
  '/Library',
  '/opt',
  '/Applications',
  '/private/etc',
  '/private/var/select',
  '/private/var/db',
  '/dev',
] as const;
const LINUX_RUNTIME_ROOTS = ['/bin', '/sbin', '/usr', '/lib', '/lib64'];
const LINUX_RUNTIME_FILES = ['/etc/alternatives', '/etc/ld.so.cache', '/etc/ssl/openssl.cnf'];

async function canonicalizePathOrAncestor(targetPath: string): Promise<string> {
  if (!isAbsolute(targetPath) || targetPath.includes('\0')) {
    throw new ProcessError('Invalid');
  }
  const normalized = path.normalize(targetPath);
  if (normalized.split('/').some(part => part === '..')) {
    throw new ProcessError('Invalid');
  }
  const suffix: string[] = [];
  for (let current = normalized; ; current = dirname(current)) {
    try {
      const resolved = await realpath(current);
      return suffix.length === 0 ? resolved : path.join(resolved, ...suffix.reverse());
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw ProcessError.fromIo(cause);
      }
      const parent = dirname(current);
      if (parent === current) {
        throw new ProcessError('Invalid');
      }
      suffix.push(basename(current));
    }
  }
}

async function resolveExternalProgramReadRoot(program: string): Promise<string | null> {
  if (!isAbsolute(program)) {
    return null;
  }
  const resolved = await realpath(program).catch(() => null);
  if (resolved === null) {
    return null;
  }
  if (MACOS_BOUNDED_READ_ROOTS.some(root => starts(resolved, root))) {
    return null;
  }
  const binDir = dirname(resolved);
  const candidate = basename(binDir) === 'bin' ? dirname(binDir) : binDir;
  const userHome = await realpath(homedir()).catch(() => homedir());
  if (candidate === '/' || candidate === userHome) {
    return binDir === '/' || binDir === userHome ? null : binDir;
  }
  return candidate;
}

const MACOS_BOUNDED_BASE_PROFILE = [
  '(version 1)',
  '(deny default)',
  '(deny network*)',
  '(allow process-exec)',
  '(allow process-fork)',
  '(allow signal (target same-sandbox))',
  '(allow process-info* (target same-sandbox))',
  '(allow sysctl-read)',
  '(allow mach-lookup)',
  '(allow ipc-posix-shm-read-data)',
  '(allow system-mac-syscall (mac-policy-name "vnguard"))',
  '(allow system-mac-syscall (require-all (mac-policy-name "Sandbox") (mac-syscall-number 67)))',
  '(allow file-read-metadata)',
  '(allow file-read* (literal "/"))',
  '(allow file-read* file-map-executable',
  ...MACOS_BOUNDED_READ_ROOTS.map(root => `  (subpath "${root}")`),
  ')',
  '(allow file-write-data (literal "/dev/null"))',
  '(allow file-ioctl (regex #"^/dev/ttys[0-9]+$"))',
].join('\n');

async function defaultExecutableProbe(candidates: readonly string[]): Promise<string | null> {
  for (const candidate of candidates) {
    const info = await stat(candidate).catch(() => undefined);
    if (info !== undefined && info.isFile() && (info.mode & 0o111) !== 0) {
      return candidate;
    }
  }
  return null;
}

function starts(targetPath: string, root: string): boolean {
  const below = relative(root, targetPath);
  return below === '' || (below !== '..' && !below.startsWith('..' + sep) && !isAbsolute(below));
}

function overlap(a: string, b: string): boolean {
  return starts(a, b) || starts(b, a);
}

async function assertCanonicalDirectory(dirPath: string, verifyDescriptor: boolean): Promise<void> {
  if (!isAbsolute(dirPath) || (await realpath(dirPath)) !== dirPath) {
    throw new ProcessError('Invalid');
  }
  if (verifyDescriptor) {
    try {
      await using _directory = await Directory.root(dirPath);
    } catch {
      throw new ProcessError('Invalid');
    }
  }
}

async function validateProtectedPath(protectedPath: string): Promise<void> {
  if (!isAbsolute(protectedPath) || protectedPath.split('/').some(part => part === '.' || part === '..')) {
    throw new ProcessError('Invalid');
  }
  for (let ancestor = protectedPath; ; ancestor = dirname(ancestor)) {
    try {
      if ((await realpath(ancestor)) !== ancestor) {
        throw new ProcessError('Invalid');
      }
      return;
    } catch (cause) {
      if (cause instanceof ProcessError) {
        throw cause;
      }
      if ((cause as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw ProcessError.fromIo(cause);
      }
    }
    if (dirname(ancestor) === ancestor) {
      break;
    }
  }
  throw new ProcessError('Invalid');
}

async function validateAndPrepareEnvironment(
  command: ProcessSpec,
  paths: OfflineSandboxPaths,
  runtimeProtectedEntries: readonly string[],
  verifyDescriptor: boolean,
): Promise<Map<string, string>> {
  validateProcessSpec(command);
  if (paths.readOnly.length > 32 || paths.protected.length === 0 || paths.protected.length > 64) {
    throw new ProcessError('Invalid');
  }
  await assertCanonicalDirectory(paths.work, verifyDescriptor);
  if (command.directory !== paths.work) {
    throw new ProcessError('Invalid');
  }
  for (const roPath of paths.readOnly) {
    await assertCanonicalDirectory(roPath, verifyDescriptor);
  }
  for (const protPath of paths.protected) {
    await validateProtectedPath(protPath);
    if (
      overlap(protPath, paths.work) ||
      paths.readOnly.some(ro => overlap(protPath, ro)) ||
      runtimeProtectedEntries.some(rt => overlap(protPath, rt))
    ) {
      throw new ProcessError('Invalid');
    }
  }
  if ([...command.environment.keys()].some(key => !ALLOWED_ENV_KEYS.includes(key))) {
    throw new ProcessError('Invalid');
  }
  const environment = new Map(command.environment);
  environment.set('HOME', paths.work);
  environment.set('TMPDIR', paths.work);
  return environment;
}

/** macOS Seatbelt (`/usr/bin/sandbox-exec`) offline process sandbox adapter. */
export class SeatbeltSandboxAdapter implements OfflineSandboxAdapter {
  readonly platform: NodeJS.Platform = 'darwin';
  private readonly probeExec: ExecutableProbe;
  private readonly verifyDirectoryDescriptor: boolean;

  constructor(options?: { readonly probeExecutable?: ExecutableProbe; readonly verifyDirectoryDescriptor?: boolean }) {
    this.probeExec = options?.probeExecutable ?? defaultExecutableProbe;
    this.verifyDirectoryDescriptor = options?.verifyDirectoryDescriptor ?? process.platform === 'darwin';
  }

  async probeCapability(): Promise<SandboxCapability> {
    const binaryPath = await this.probeExec(['/usr/bin/sandbox-exec']);
    if (binaryPath === null) {
      return {
        available: false,
        platform: 'darwin',
        reasonCode: 'macos_seatbelt_missing',
        message: 'macOS Seatbelt (/usr/bin/sandbox-exec) 不可用，已按安全策略拒绝无沙箱离线执行。',
      };
    }
    return {
      available: true,
      platform: 'darwin',
      mechanism: 'seatbelt',
      binaryPath,
    };
  }

  async prepareOfflineCommand(command: ProcessSpec, paths: OfflineSandboxPaths): Promise<ProcessSpec> {
    const capability = await this.probeCapability();
    if (!capability.available) {
      throw new ProcessError('Unsupported');
    }
    const environment = await validateAndPrepareEnvironment(
      command,
      paths,
      [...MACOS_RUNTIME_ROOTS, ...MACOS_RUNTIME_FILES],
      this.verifyDirectoryDescriptor,
    );
    let profile = BASE;
    if (paths.allowSystemMetadata) {
      profile += '\n(allow sysctl-read)';
    }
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
      program: capability.binaryPath,
      arguments: arguments_,
      environment,
    };
  }

  async prepareOfflineBoundedProcess(input: OfflineBoundedProcessInput): Promise<OfflineBoundedProcessCommand> {
    const capability = await this.probeCapability();
    if (!capability.available) {
      throw Object.assign(new Error(capability.message), { reasonCode: capability.reasonCode });
    }
    const work = await canonicalizePathOrAncestor(input.cwd);
    const allowCwdWrite = input.allowCwdWrite !== false;
    const args: string[] = ['-D', `WORK=${work}`];
    const profileLines: string[] = [MACOS_BOUNDED_BASE_PROFILE];

    if (allowCwdWrite) {
      profileLines.push('(allow file-read* file-write* file-map-executable (subpath (param "WORK")))');
      profileLines.push('(deny file-write-unlink (literal (param "WORK")))');
    } else {
      profileLines.push('(allow file-read* (subpath (param "WORK")))');
    }

    const programReadRoot = await resolveExternalProgramReadRoot(input.program);
    if (programReadRoot !== null && !starts(programReadRoot, work)) {
      args.push('-D', `PROGRAM_ROOT=${programReadRoot}`);
      profileLines.push('(allow file-read* file-map-executable (subpath (param "PROGRAM_ROOT")))');
    }

    const grantedWriteRoots: string[] = allowCwdWrite ? [work] : [];
    if (input.isolatedTempDir !== undefined) {
      const tempDir = await canonicalizePathOrAncestor(input.isolatedTempDir);
      if (!grantedWriteRoots.some(root => starts(tempDir, root))) {
        args.push('-D', `TEMP=${tempDir}`);
        profileLines.push('(allow file-read* file-write* file-map-executable (subpath (param "TEMP")))');
        profileLines.push('(deny file-write-unlink (literal (param "TEMP")))');
        grantedWriteRoots.push(tempDir);
      }
    }

    if (input.writePaths !== undefined) {
      let writeIndex = 0;
      for (const rawWritePath of input.writePaths) {
        const canonicalWrite = await canonicalizePathOrAncestor(rawWritePath);
        if (grantedWriteRoots.some(root => starts(canonicalWrite, root))) {
          continue;
        }
        const paramName = `WRITE_${writeIndex}`;
        writeIndex += 1;
        args.push('-D', `${paramName}=${canonicalWrite}`);
        profileLines.push(`(allow file-read* file-write* file-map-executable (subpath (param "${paramName}")))`);
        grantedWriteRoots.push(canonicalWrite);
      }
    }

    if (input.readPaths !== undefined) {
      let readIndex = 0;
      for (const rawReadPath of input.readPaths) {
        const canonicalRead = await canonicalizePathOrAncestor(rawReadPath);
        if (grantedWriteRoots.some(root => starts(canonicalRead, root)) || starts(canonicalRead, work)) {
          continue;
        }
        const paramName = `READ_${readIndex}`;
        readIndex += 1;
        args.push('-D', `${paramName}=${canonicalRead}`);
        profileLines.push(`(allow file-read* (subpath (param "${paramName}")))`);
      }
    }

    args.push('-p', profileLines.join('\n'), '--', input.program, ...input.args);
    return {
      program: capability.binaryPath,
      args,
    };
  }
}

/** Linux Bubblewrap (`bwrap`) offline network + filesystem namespace sandbox adapter. */
export class BubblewrapSandboxAdapter implements OfflineSandboxAdapter {
  readonly platform: NodeJS.Platform = 'linux';
  private readonly probeExec: ExecutableProbe;
  private readonly verifyDirectoryDescriptor: boolean;

  constructor(options?: { readonly probeExecutable?: ExecutableProbe; readonly verifyDirectoryDescriptor?: boolean }) {
    this.probeExec = options?.probeExecutable ?? defaultExecutableProbe;
    this.verifyDirectoryDescriptor = options?.verifyDirectoryDescriptor ?? process.platform === 'linux';
  }

  private candidateBwrapPaths(): string[] {
    const envDirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
    const dirs = ['/usr/bin', '/bin', '/usr/local/bin', ...envDirs];
    return [...new Set(dirs.map(dir => path.join(dir, 'bwrap')))];
  }

  async probeCapability(): Promise<SandboxCapability> {
    const binaryPath = await this.probeExec(this.candidateBwrapPaths());
    if (binaryPath === null) {
      return {
        available: false,
        platform: 'linux',
        reasonCode: 'linux_bwrap_missing',
        message: 'Linux 未检测到 bubblewrap (bwrap)，离线网络与文件系统沙箱不可用，已拒绝降级为无沙箱执行。',
      };
    }
    return {
      available: true,
      platform: 'linux',
      mechanism: 'bubblewrap',
      binaryPath,
    };
  }

  async prepareOfflineCommand(command: ProcessSpec, paths: OfflineSandboxPaths): Promise<ProcessSpec> {
    const capability = await this.probeCapability();
    if (!capability.available) {
      throw new ProcessError('Unsupported');
    }
    const environment = await validateAndPrepareEnvironment(
      command,
      paths,
      [...LINUX_RUNTIME_ROOTS, ...LINUX_RUNTIME_FILES],
      this.verifyDirectoryDescriptor,
    );
    const arguments_: (string | Uint8Array)[] = [
      '--unshare-net',
      '--unshare-ipc',
      '--unshare-pid',
      '--die-with-parent',
      '--new-session',
      '--proc',
      '/proc',
      '--dev',
      '/dev',
    ];
    for (const roRoot of [...LINUX_RUNTIME_ROOTS, ...LINUX_RUNTIME_FILES]) {
      arguments_.push('--ro-bind-try', roRoot, roRoot);
    }
    arguments_.push('--bind', paths.work, paths.work);
    for (const roPath of paths.readOnly) {
      arguments_.push('--ro-bind', roPath, roPath);
    }
    arguments_.push('--chdir', paths.work, '--', command.program, ...command.arguments);
    return {
      ...command,
      program: capability.binaryPath,
      arguments: arguments_,
      environment,
    };
  }

  async prepareOfflineBoundedProcess(input: OfflineBoundedProcessInput): Promise<OfflineBoundedProcessCommand> {
    const capability = await this.probeCapability();
    if (!capability.available) {
      throw Object.assign(new Error(capability.message), { reasonCode: capability.reasonCode });
    }
    const args: string[] = [
      '--unshare-net',
      '--die-with-parent',
      '--ro-bind',
      '/',
      '/',
      '--dev',
      '/dev',
      '--proc',
      '/proc',
    ];
    const bound = new Set<string>();
    if (input.allowCwdWrite !== false) {
      args.push('--bind', input.cwd, input.cwd);
      bound.add(input.cwd);
    }
    if (input.isolatedTempDir !== undefined && !bound.has(input.isolatedTempDir)) {
      args.push('--bind', input.isolatedTempDir, input.isolatedTempDir);
      bound.add(input.isolatedTempDir);
    }
    if (input.writePaths !== undefined) {
      for (const writePath of input.writePaths) {
        if (!bound.has(writePath)) {
          args.push('--bind-try', writePath, writePath);
          bound.add(writePath);
        }
      }
    }
    args.push('--chdir', input.cwd, '--', input.program, ...input.args);
    return {
      program: capability.binaryPath,
      args,
    };
  }
}

/** Fail-closed adapter for Windows and platforms lacking native offline sandboxing. */
export class FailClosedSandboxAdapter implements OfflineSandboxAdapter {
  readonly platform: NodeJS.Platform;

  constructor(platform: NodeJS.Platform) {
    this.platform = platform;
  }

  async probeCapability(): Promise<SandboxCapability> {
    return {
      available: false,
      platform: this.platform,
      reasonCode: 'platform_offline_sandbox_unavailable',
      message: `当前平台（${this.platform}）尚未提供原生离线进程沙箱，已按安全策略拒绝无沙箱执行。`,
    };
  }

  async prepareOfflineCommand(_command: ProcessSpec, _paths: OfflineSandboxPaths): Promise<ProcessSpec> {
    throw new ProcessError('Unsupported');
  }

  async prepareOfflineBoundedProcess(_input: OfflineBoundedProcessInput): Promise<OfflineBoundedProcessCommand> {
    const capability = await this.probeCapability();
    if (capability.available) {
      throw new ProcessError('Unsupported');
    }
    throw Object.assign(new Error(capability.message), { reasonCode: capability.reasonCode });
  }
}

export function offlineSandboxAdapterForPlatform(
  platform: NodeJS.Platform = process.platform,
  options?: { readonly probeExecutable?: ExecutableProbe; readonly verifyDirectoryDescriptor?: boolean },
): OfflineSandboxAdapter {
  if (platform === 'darwin') {
    return new SeatbeltSandboxAdapter(options);
  }
  if (platform === 'linux') {
    return new BubblewrapSandboxAdapter(options);
  }
  return new FailClosedSandboxAdapter(platform);
}

let cachedHostCapability: Promise<SandboxCapability> | undefined;

export function probeHostOfflineSandboxCapability(): Promise<SandboxCapability> {
  return (cachedHostCapability ??= offlineSandboxAdapterForPlatform(process.platform).probeCapability());
}

export function resetHostOfflineSandboxCapabilityCacheForTest(): void {
  cachedHostCapability = undefined;
}
