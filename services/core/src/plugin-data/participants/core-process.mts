import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir, readdir, readFile, stat} from 'node:fs/promises';
import path from 'node:path';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {
  ParticipantError,
  optionalPayloadString,
  requirePayloadObject,
  requirePayloadString,
  type ParticipantContext,
  type PluginParticipantRegistry,
} from './index.mts';
import {assertNoSymlinks, resolveWorkspaceScope, validateRelative} from './core-workspace.mts';
import {offlineSandboxAdapterForPlatform} from '../../agent/process.mts';

const PROGRAM_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/u;
const PATH_VAR_KEY_RE = /^[A-Z][A-Z0-9_]{0,31}$/u;
const JOB_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const PATH_VAR_PLACEHOLDER_RE = /\$\{pathVar:([A-Z][A-Z0-9_]{0,31})\}/gu;
const VERSION_FLAGS = new Set(['-v', '-V', '--version', '-version']);
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const DEFAULT_OUTPUT_BYTES = 1024 * 1024;
const MAX_STDIN_BYTES = 4 * 1024 * 1024;
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/u;
const MAX_CONCURRENT_JOBS_PER_PLUGIN = 8;
const COMPLETED_JOB_TTL_MS = 5 * 60_000;
const AMBIENT_SAFE_ENV_KEYS = ['LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'TZ'] as const;
const ALLOWED_CALLER_ENV_KEYS = new Set([
  'NO_COLOR',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TZ',
  'openin_any',
  'openout_any',
  'shell_escape',
  'GIT_CEILING_DIRECTORIES',
  'GIT_CONFIG_NOSYSTEM',
  'GIT_TERMINAL_PROMPT',
]);
const SAFE_ASCII_VALUE_RE = /^[\x20-\x7e]{1,128}$/u;

function expandPathVarString(
  raw: string,
  resolvedVars: ReadonlyMap<string, string>,
  usedKeys?: Set<string>,
): string {
  return raw.replace(PATH_VAR_PLACEHOLDER_RE, (_m, key: string) => {
    const target = resolvedVars.get(key);
    if (target === undefined) throw new ParticipantError('invalid_input', `未声明的路径变量：${key}`);
    usedKeys?.add(key);
    return target;
  });
}

function validateAndBuildCallerEnv(
  rawEnv: JsonValue | undefined,
  resolvedVars: ReadonlyMap<string, string>,
): Readonly<Record<string, string>> {
  if (rawEnv === undefined || rawEnv === null) return {};
  if (typeof rawEnv !== 'object' || Array.isArray(rawEnv)) {
    throw new ParticipantError('invalid_input', '进程环境变量映射无效。');
  }
  const result: Record<string, string> = {};
  for (const [key, rawValue] of Object.entries(rawEnv as Record<string, unknown>)) {
    if (!ALLOWED_CALLER_ENV_KEYS.has(key)) {
      throw new ParticipantError('invalid_input', `不允许传递环境变量：${key}`);
    }
    if (typeof rawValue !== 'string' || rawValue.includes('\0') || rawValue.length > 4096) {
      throw new ParticipantError('invalid_input', `环境变量取值无效：${key}`);
    }
    if (key === 'openin_any' || key === 'openout_any') {
      if (rawValue !== 'p' && rawValue !== 'r') {
        throw new ParticipantError('invalid_input', `环境变量取值无效：${key}`);
      }
      result[key] = rawValue;
    } else if (key === 'shell_escape') {
      if (rawValue !== 'f' && rawValue !== '0') {
        throw new ParticipantError('invalid_input', `环境变量取值无效：${key}`);
      }
      result[key] = rawValue;
    } else if (key === 'GIT_CONFIG_NOSYSTEM' || key === 'GIT_TERMINAL_PROMPT') {
      if (rawValue !== '0' && rawValue !== '1') {
        throw new ParticipantError('invalid_input', `环境变量取值无效：${key}`);
      }
      result[key] = rawValue;
    } else if (key === 'NO_COLOR') {
      if (!/^[A-Za-z0-9._-]{1,32}$/u.test(rawValue)) {
        throw new ParticipantError('invalid_input', `环境变量取值无效：${key}`);
      }
      result[key] = rawValue;
    } else if (key === 'GIT_CEILING_DIRECTORIES') {
      const expanded = resolvedVars.size > 0 ? expandPathVarString(rawValue, resolvedVars) : rawValue;
      const entries = expanded.split(path.delimiter);
      if (entries.length === 0 || entries.some(entry => entry === '' || !path.isAbsolute(entry) || entry.includes('\0') || entry.split(/[\\/]/u).includes('..'))) {
        throw new ParticipantError('invalid_input', 'GIT_CEILING_DIRECTORIES 必须为合法绝对路径。');
      }
      result[key] = expanded;
    } else {
      if (!SAFE_ASCII_VALUE_RE.test(rawValue)) {
        throw new ParticipantError('invalid_input', `环境变量取值无效：${key}`);
      }
      result[key] = rawValue;
    }
  }
  return result;
}

function buildMinimalSafeEnv(options: {
  readonly cwd: string;
  readonly envPath?: string | undefined;
  readonly isolatedTempDir?: string | undefined;
  readonly extraEnv?: Readonly<Record<string, string>> | undefined;
}): NodeJS.ProcessEnv {
  const safeEnv: NodeJS.ProcessEnv = {};
  for (const key of AMBIENT_SAFE_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) safeEnv[key] = value;
  }
  if (process.platform === 'win32') {
    if (process.env.SYSTEMROOT !== undefined) safeEnv.SYSTEMROOT = process.env.SYSTEMROOT;
    if (process.env.ComSpec !== undefined) safeEnv.ComSpec = process.env.ComSpec;
  }
  safeEnv.PATH = options.envPath ?? process.env.PATH ?? '/usr/bin:/bin';
  safeEnv.HOME = options.isolatedTempDir ?? options.cwd;
  safeEnv.TMPDIR = options.isolatedTempDir ?? options.cwd;
  if (options.extraEnv !== undefined) {
    for (const [key, value] of Object.entries(options.extraEnv)) {
      safeEnv[key] = value;
    }
  }
  return safeEnv;
}

async function systemSearchDirs(): Promise<readonly string[]> {
  const dirs: string[] = [];
  if (process.platform === 'darwin') {
    const etcPaths = await readFile('/etc/paths', 'utf8').catch(() => '');
    for (const line of etcPaths.split(/\r?\n/u)) {const trimmed = line.trim(); if (trimmed) dirs.push(trimmed);}
    const entries = await readdir('/etc/paths.d').catch(() => [] as string[]);
    for (const entry of entries.sort()) {
      const content = await readFile(path.join('/etc/paths.d', entry), 'utf8').catch(() => '');
      for (const line of content.split(/\r?\n/u)) {const trimmed = line.trim(); if (trimmed) dirs.push(trimmed);}
    }
  }
  dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin');
  if (process.env.PATH !== undefined) dirs.push(...process.env.PATH.split(path.delimiter).filter(Boolean));
  return [...new Set(dirs)];
}

async function resolveExecutable(name: string, dirs: readonly string[]): Promise<string | null> {
  for (const dir of dirs) {
    const candidate = path.join(dir, name);
    const info = await stat(candidate).catch(() => undefined);
    if (info !== undefined && info.isFile() && (process.platform === 'win32' || (info.mode & 0o111) !== 0)) {
      return candidate;
    }
  }
  return null;
}

type BoundedProcessOutcome = {
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
  readonly stdout: string;
  readonly stdoutBase64?: string;
  readonly stderr: string;
  readonly truncated: boolean;
};

interface BoundedProcessOptions {
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly offline: boolean;
  readonly envPath?: string | undefined;
  readonly extraEnv?: Readonly<Record<string, string>> | undefined;
  readonly isolatedTempDir?: string | undefined;
  readonly writePaths?: readonly string[] | undefined;
  readonly readPaths?: readonly string[] | undefined;
  readonly allowCwdWrite?: boolean | undefined;
  readonly binaryStdout?: boolean | undefined;
  readonly stdin?: Buffer | undefined;
  readonly signal?: AbortSignal | undefined;
}

interface SpawnedBoundedProcess {
  readonly promise: Promise<BoundedProcessOutcome>;
  readonly kill: () => void;
}

async function spawnBoundedProcess(options: BoundedProcessOptions): Promise<SpawnedBoundedProcess> {
  let command = options.program;
  let args = [...options.args];
  if (options.offline) {
    try {
      const prepared = await offlineSandboxAdapterForPlatform().prepareOfflineBoundedProcess({
        program: options.program,
        args: options.args,
        cwd: options.cwd,
        isolatedTempDir: options.isolatedTempDir,
        writePaths: options.writePaths,
        readPaths: options.readPaths,
        allowCwdWrite: options.allowCwdWrite,
      });
      command = prepared.program;
      args = [...prepared.args];
    } catch (cause) {
      const reasonCode =
        cause !== null && typeof cause === 'object' && 'reasonCode' in cause && typeof cause.reasonCode === 'string'
          ? cause.reasonCode
          : 'offline_sandbox_unavailable';
      const message = cause instanceof Error ? cause.message : '离线进程沙箱不可用，已拒绝无沙箱执行。';
      throw new ParticipantError('offline_sandbox_unavailable', message, {reasonCode});
    }
  }
  const baseEnv = buildMinimalSafeEnv({
    cwd: options.cwd,
    envPath: options.envPath,
    isolatedTempDir: options.isolatedTempDir,
    extraEnv: options.extraEnv,
  });
  const child = spawn(command, args, {
    cwd: options.cwd,
    shell: false,
    env: baseEnv,
    stdio: [options.stdin !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });
  if (options.stdin !== undefined && child.stdin !== null) {
    // Ignore EPIPE / premature close when the child exits before draining all stdin.
    child.stdin.on('error', () => undefined);
    child.stdin.end(options.stdin);
  }
  const killGroup = () => {
    if (child.pid === undefined) return;
    try {
      if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
      else child.kill('SIGKILL');
    } catch { /* process may already have exited */ }
  };

  const promise = new Promise<BoundedProcessOutcome>((resolve, reject) => {
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let totalBytes = 0;
    let truncated = false;
    let timedOut = false;
    let cancelled = false;
    let settled = false;

    const append = (chunks: Buffer[], chunk: Buffer) => {
      if (totalBytes >= options.maxOutputBytes) {truncated = true; return;}
      const remaining = options.maxOutputBytes - totalBytes;
      if (chunk.byteLength > remaining) {
        chunks.push(chunk.subarray(0, remaining));
        totalBytes += remaining;
        truncated = true;
      } else {
        chunks.push(chunk);
        totalBytes += chunk.byteLength;
      }
    };
    child.stdout?.on('data', (chunk: Buffer) => append(outChunks, chunk));
    child.stderr?.on('data', (chunk: Buffer) => append(errChunks, chunk));

    const timer = setTimeout(() => {timedOut = true; killGroup();}, options.timeoutMs);
    timer.unref?.();
    const onAbort = () => {cancelled = true; killGroup();};
    options.signal?.addEventListener('abort', onAbort, {once: true});
    if (options.signal?.aborted) onAbort();

    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      cb();
    };

    child.on('error', cause => finish(() => {
      const code = (cause as NodeJS.ErrnoException).code === 'ENOENT' ? 'program_not_found' : 'process_error';
      reject(new ParticipantError(code, `受约束子进程启动失败：${cause.message}`));
    }));
    child.on('close', code => finish(() => {
      const stdoutBuffer = Buffer.concat(outChunks);
      resolve({
        exitCode: code,
        timedOut,
        cancelled,
        stdout: options.binaryStdout ? '' : stdoutBuffer.toString('utf8'),
        ...(options.binaryStdout ? {stdoutBase64: stdoutBuffer.toString('base64')} : {}),
        stderr: Buffer.concat(errChunks).toString('utf8'),
        truncated,
      });
    }));
  });
  return {promise, kill: killGroup};
}

async function runBoundedProcess(options: BoundedProcessOptions): Promise<BoundedProcessOutcome> {
  const spawned = await spawnBoundedProcess(options);
  return spawned.promise;
}

interface BackgroundProcessJob {
  readonly pluginId: string;
  readonly jobId: string;
  readonly startedAt: number;
  readonly controller: AbortController;
  readonly kill: () => void;
  readonly returnPathVars: boolean;
  readonly resolvedPathVars: Readonly<Record<string, string>>;
  status: 'running' | 'completed' | 'error';
  completedAt?: number;
  outcome?: BoundedProcessOutcome;
  errorCode?: string;
  errorMessage?: string;
}

const backgroundJobs = new Map<string, BackgroundProcessJob>();
let exitCleanupRegistered = false;

function registerExitCleanup(): void {
  if (exitCleanupRegistered) return;
  exitCleanupRegistered = true;
  process.once('exit', () => {
    for (const job of backgroundJobs.values()) {
      if (job.status === 'running') job.kill();
    }
    backgroundJobs.clear();
  });
}

function pruneExpiredJobs(now = Date.now()): void {
  for (const [key, job] of backgroundJobs) {
    if (job.status !== 'running' && job.completedAt !== undefined && now - job.completedAt >= COMPLETED_JOB_TTL_MS) {
      backgroundJobs.delete(key);
    }
  }
}

interface PreparedProcessCall {
  readonly options: BoundedProcessOptions;
  readonly resolvedPathVars: Readonly<Record<string, string>>;
  readonly returnPathVars: boolean;
  readonly record: {readonly [key: string]: JsonValue};
}

async function prepareProcessCall(context: ParticipantContext, payload: JsonValue): Promise<PreparedProcessCall> {
  const record = requirePayloadObject(payload, '受约束进程执行请求无效。');
  const program = requirePayloadString(record, 'program', '可执行程序名无效。');
  if (!PROGRAM_RE.test(program)) throw new ParticipantError('invalid_input', '只允许直接程序名，不支持路径或 shell 命令。');
  const rawArgs = record.args ?? [];
  if (!Array.isArray(rawArgs) || rawArgs.length > 128 || rawArgs.some(item => typeof item !== 'string' || item.includes('\0'))) {
    throw new ParticipantError('invalid_input', '进程参数无效。');
  }
  const cwdRelative = validateRelative(optionalPayloadString(record, 'cwdRelative', '工作区路径无效。') ?? '', true);
  const mustExistCwd = record.mustExistCwd === true;
  const root = await resolveWorkspaceScope(context, record, !mustExistCwd);
  const cwd = await assertNoSymlinks(root, cwdRelative);
  if (mustExistCwd) {
    const info = await stat(cwd).catch(() => undefined);
    if (info === undefined || !info.isDirectory()) throw new ParticipantError('not_found', '工作区目录不存在。');
  } else {
    await mkdir(cwd, {recursive: true});
  }
  const resolvedVars = new Map<string, string>();
  const readOnlyVarKeys = new Set<string>();
  if (record.pathVars !== undefined && record.pathVars !== null) {
    if (typeof record.pathVars !== 'object' || Array.isArray(record.pathVars)) {
      throw new ParticipantError('invalid_input', '路径变量映射无效。');
    }
    for (const [key, val] of Object.entries(record.pathVars as Record<string, unknown>)) {
      if (!PATH_VAR_KEY_RE.test(key)) {
        throw new ParticipantError('invalid_input', '路径变量键值无效。');
      }
      if (typeof val === 'string') {
        const rel = validateRelative(val, true);
        resolvedVars.set(key, await assertNoSymlinks(root, rel));
      } else if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
        const spec = val as {readonly [k: string]: JsonValue};
        const targetRoot = await resolveWorkspaceScope(context, spec, spec.createScope === true);
        const rel = validateRelative(optionalPayloadString(spec, 'relativePath', '路径变量相对路径无效。') ?? '', true);
        const resolvedPath = await assertNoSymlinks(targetRoot, rel);
        if (spec.createParent === true) await mkdir(path.dirname(resolvedPath), {recursive: true});
        resolvedVars.set(key, resolvedPath);
        if (spec.readOnly === true) readOnlyVarKeys.add(key);
      } else {
        throw new ParticipantError('invalid_input', '路径变量键值无效。');
      }
    }
  }
  let expandIndices: Set<number> | undefined;
  if (record.expandPathVarIndices !== undefined && record.expandPathVarIndices !== null) {
    if (
      !Array.isArray(record.expandPathVarIndices)
      || record.expandPathVarIndices.some(
        idx => typeof idx !== 'number' || !Number.isSafeInteger(idx) || idx < 0 || idx >= rawArgs.length,
      )
    ) {
      throw new ParticipantError('invalid_input', '路径变量展开索引无效。');
    }
    expandIndices = new Set(record.expandPathVarIndices as readonly number[]);
  }
  const argUsedVarKeys = new Set<string>();
  const expandedArgs = (rawArgs as readonly string[]).map((arg, index) => {
    if (expandIndices !== undefined) {
      return expandIndices.has(index) ? expandPathVarString(arg, resolvedVars, argUsedVarKeys) : arg;
    }
    if (resolvedVars.size === 0) return arg;
    return expandPathVarString(arg, resolvedVars, argUsedVarKeys);
  });
  const extraEnv = validateAndBuildCallerEnv(record.env, resolvedVars);
  const writePaths: string[] = [];
  const readPaths: string[] = [];
  for (const [key, targetPath] of resolvedVars) {
    if (!argUsedVarKeys.has(key)) continue;
    if (readOnlyVarKeys.has(key)) readPaths.push(targetPath);
    else writePaths.push(targetPath);
  }
  let isolatedTempDir: string | undefined;
  if (record.isolatedTemp === true) {
    isolatedTempDir = path.join(root, '.ra-tmp-home');
    await mkdir(isolatedTempDir, {recursive: true});
  }
  const rawTimeout = record.timeoutMs;
  const timeoutMs = rawTimeout === undefined ? DEFAULT_TIMEOUT_MS
    : typeof rawTimeout === 'number' && Number.isSafeInteger(rawTimeout) && rawTimeout >= 100 && rawTimeout <= MAX_TIMEOUT_MS
      ? rawTimeout : (() => {throw new ParticipantError('invalid_input', '进程超时必须在 100ms 到 120000ms 之间。');})();
  const rawMaxBytes = record.maxOutputBytes;
  const maxOutputBytes = rawMaxBytes === undefined ? DEFAULT_OUTPUT_BYTES
    : typeof rawMaxBytes === 'number' && Number.isSafeInteger(rawMaxBytes) && rawMaxBytes >= 256 && rawMaxBytes <= MAX_OUTPUT_BYTES
      ? rawMaxBytes : (() => {throw new ParticipantError('invalid_input', '输出上限必须在 256B 到 16MiB 之间。');})();
  const offline = record.offline === undefined ? true : typeof record.offline === 'boolean'
    ? record.offline : (() => {throw new ParticipantError('invalid_input', 'offline 标志必须为布尔值。');})();
  const binaryStdout = record.binaryStdout === true;
  const hasStdinText = record.stdin !== undefined && record.stdin !== null;
  const hasStdinBase64 = record.stdinBase64 !== undefined && record.stdinBase64 !== null;
  if (hasStdinText && hasStdinBase64) {
    throw new ParticipantError('invalid_input', '不能同时传递 stdin 与 stdinBase64。');
  }
  let stdin: Buffer | undefined;
  if (hasStdinText) {
    if (typeof record.stdin !== 'string') {
      throw new ParticipantError('invalid_input', '进程标准输入必须为字符串。');
    }
    const byteLength = Buffer.byteLength(record.stdin, 'utf8');
    if (byteLength > MAX_STDIN_BYTES) {
      throw new ParticipantError('invalid_input', '进程标准输入超过 4 MiB 上限。');
    }
    stdin = Buffer.from(record.stdin, 'utf8');
  } else if (hasStdinBase64) {
    if (typeof record.stdinBase64 !== 'string') {
      throw new ParticipantError('invalid_input', '进程标准输入 Base64 必须为字符串。');
    }
    const maxEncodedLength = Math.ceil(MAX_STDIN_BYTES / 3) * 4;
    if (record.stdinBase64.length > maxEncodedLength) {
      throw new ParticipantError('invalid_input', '进程标准输入超过 4 MiB 上限。');
    }
    if (record.stdinBase64.length % 4 !== 0 || !STRICT_BASE64_RE.test(record.stdinBase64)) {
      throw new ParticipantError('invalid_input', '进程标准输入 Base64 格式无效。');
    }
    const decoded = Buffer.from(record.stdinBase64, 'base64');
    if (decoded.byteLength > MAX_STDIN_BYTES) {
      throw new ParticipantError('invalid_input', '进程标准输入超过 4 MiB 上限。');
    }
    stdin = decoded;
  }
  const dirs = await systemSearchDirs();
  const resolved = (await resolveExecutable(program, dirs)) ?? program;
  return {
    record,
    returnPathVars: record.returnPathVars === true,
    resolvedPathVars: Object.fromEntries(resolvedVars),
    options: {
      program: resolved,
      args: expandedArgs,
      cwd,
      timeoutMs,
      maxOutputBytes,
      offline,
      envPath: dirs.join(path.delimiter),
      extraEnv,
      isolatedTempDir,
      writePaths,
      readPaths,
      binaryStdout,
      stdin,
    },
  };
}

/** Generic bounded direct-exec child-process participant (`core.process`). */
export function registerCoreProcessParticipants(registry: PluginParticipantRegistry): void {
  registry.register('core.process', {
    probeTools: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '工具探测请求无效。');
        const names = record.names;
        if (!Array.isArray(names) || names.length === 0 || names.length > 16 || names.some(item => typeof item !== 'string' || !PROGRAM_RE.test(item))) {
          throw new ParticipantError('invalid_input', '工具名称列表无效。');
        }
        const rawFlags = record.versionFlags;
        const versionFlags = new Map<string, string>();
        if (rawFlags !== undefined && rawFlags !== null) {
          if (typeof rawFlags !== 'object' || Array.isArray(rawFlags)) {
            throw new ParticipantError('invalid_input', '版本探测参数无效。');
          }
          for (const [k, v] of Object.entries(rawFlags as Record<string, unknown>)) {
            if (typeof v !== 'string' || !VERSION_FLAGS.has(v)) {
              throw new ParticipantError('invalid_input', '版本探测参数无效。');
            }
            versionFlags.set(k, v);
          }
        }
        const dirs = await systemSearchDirs();
        const envPath = dirs.join(path.delimiter);
        const results: JsonValue[] = [];
        for (const name of names as string[]) {
          const executablePath = await resolveExecutable(name, dirs);
          if (executablePath === null) {
            results.push({name, available: false, path: null, version: null});
            continue;
          }
          try {
            const out = await runBoundedProcess({
              program: executablePath, args: [versionFlags.get(name) ?? '--version'], cwd: process.cwd(),
              timeoutMs: 2_000, maxOutputBytes: 4096, offline: true, allowCwdWrite: false, envPath, signal: context.signal,
            });
            const line = (out.stdout || out.stderr).split(/\r?\n/u).find(item => item.trim() !== '')?.trim();
            const version = line === undefined ? null : Array.from(line).slice(0, 180).join('');
            results.push({name, available: true, path: executablePath, version});
          } catch {
            results.push({name, available: true, path: executablePath, version: null});
          }
        }
        return {tools: results, checkedAt: new Date().toISOString()};
      },
    },
    run: {
      access: 'read',
      async handle(context, payload) {
        const prepared = await prepareProcessCall(context, payload);
        const outcome = await runBoundedProcess({
          ...prepared.options,
          signal: context.signal,
        });
        return prepared.returnPathVars
          ? {...outcome, resolvedPathVars: prepared.resolvedPathVars}
          : outcome;
      },
    },
    start: {
      access: 'read',
      async handle(context, payload) {
        pruneExpiredJobs();
        const prepared = await prepareProcessCall(context, payload);
        const requestedJobId = optionalPayloadString(prepared.record, 'jobId', '后台进程任务标识无效。');
        const jobId = requestedJobId === null ? randomUUID() : requestedJobId.trim();
        if (!JOB_ID_RE.test(jobId)) {
          throw new ParticipantError('invalid_input', '后台进程任务标识格式无效。');
        }
        const key = `${context.pluginId}\0${jobId}`;
        const existing = backgroundJobs.get(key);
        if (existing !== undefined && existing.status === 'running') {
          throw new ParticipantError('conflict', '后台进程任务标识已存在且仍在运行。');
        }
        let activeCount = 0;
        for (const item of backgroundJobs.values()) {
          if (item.pluginId === context.pluginId && item.status === 'running') activeCount += 1;
        }
        if (activeCount >= MAX_CONCURRENT_JOBS_PER_PLUGIN) {
          throw new ParticipantError('resource_exhausted', '插件后台进程并发数量已达上限。');
        }
        const controller = new AbortController();
        const spawned = await spawnBoundedProcess({
          ...prepared.options,
          signal: controller.signal,
        });
        registerExitCleanup();
        const job: BackgroundProcessJob = {
          pluginId: context.pluginId,
          jobId,
          startedAt: Date.now(),
          controller,
          kill: spawned.kill,
          returnPathVars: prepared.returnPathVars,
          resolvedPathVars: prepared.resolvedPathVars,
          status: 'running',
        };
        backgroundJobs.set(key, job);
        spawned.promise.then(
          outcome => {
            job.status = 'completed';
            job.outcome = outcome;
            job.completedAt = Date.now();
          },
          cause => {
            job.status = 'error';
            job.errorCode = cause instanceof ParticipantError ? cause.code : 'process_error';
            job.errorMessage = cause instanceof Error ? cause.message : String(cause);
            job.completedAt = Date.now();
          },
        );
        return {
          jobId,
          status: 'running',
          ...(prepared.returnPathVars ? {resolvedPathVars: prepared.resolvedPathVars} : {}),
        };
      },
    },
    poll: {
      access: 'read',
      async handle(context, payload) {
        pruneExpiredJobs();
        const record = requirePayloadObject(payload, '后台进程状态查询请求无效。');
        const jobId = requirePayloadString(record, 'jobId', '后台进程任务标识无效。').trim();
        if (!JOB_ID_RE.test(jobId)) {
          throw new ParticipantError('invalid_input', '后台进程任务标识格式无效。');
        }
        const consume = record.consume === true;
        const key = `${context.pluginId}\0${jobId}`;
        const job = backgroundJobs.get(key);
        if (job === undefined) {
          return {jobId, status: 'not_found'};
        }
        if (job.status === 'running') {
          return {jobId, status: 'running', elapsedMs: Math.max(0, Date.now() - job.startedAt)};
        }
        if (consume) backgroundJobs.delete(key);
        if (job.status === 'error') {
          return {
            jobId,
            status: 'error',
            code: job.errorCode ?? 'process_error',
            message: job.errorMessage ?? '后台进程执行失败。',
          };
        }
        const outcome = job.outcome!;
        return {
          jobId,
          status: 'completed',
          ...outcome,
          ...(job.returnPathVars ? {resolvedPathVars: job.resolvedPathVars} : {}),
        };
      },
    },
    cancel: {
      access: 'read',
      async handle(context, payload) {
        pruneExpiredJobs();
        const record = requirePayloadObject(payload, '后台进程取消请求无效。');
        const jobId = requirePayloadString(record, 'jobId', '后台进程任务标识无效。').trim();
        if (!JOB_ID_RE.test(jobId)) {
          throw new ParticipantError('invalid_input', '后台进程任务标识格式无效。');
        }
        const key = `${context.pluginId}\0${jobId}`;
        const job = backgroundJobs.get(key);
        if (job === undefined) {
          return {jobId, cancelled: false, status: 'not_found'};
        }
        if (job.status === 'running') {
          job.controller.abort();
          return {jobId, cancelled: true, status: 'running'};
        }
        return {
          jobId,
          cancelled: job.status === 'completed' && job.outcome?.cancelled === true,
          status: job.status,
        };
      },
    },
  });
}
