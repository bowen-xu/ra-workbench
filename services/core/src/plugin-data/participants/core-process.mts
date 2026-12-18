import {spawn} from 'node:child_process';
import {mkdir, readdir, readFile, stat} from 'node:fs/promises';
import path from 'node:path';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {
  ParticipantError,
  optionalPayloadString,
  requirePayloadObject,
  requirePayloadString,
  type PluginParticipantRegistry,
} from './index.mts';
import {assertNoSymlinks, resolveWorkspaceScope, validateRelative} from './core-workspace.mts';
import {offlineSandboxAdapterForPlatform} from '../../agent/process.mts';

const PROGRAM_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/u;
const PATH_VAR_KEY_RE = /^[A-Z][A-Z0-9_]{0,31}$/u;
const VERSION_FLAGS = new Set(['-v', '-V', '--version', '-version']);
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const DEFAULT_OUTPUT_BYTES = 1024 * 1024;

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

async function runBoundedProcess(options: {
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly offline: boolean;
  readonly envPath?: string | undefined;
  readonly isolatedTempDir?: string | undefined;
  readonly binaryStdout?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<{readonly exitCode: number | null; readonly timedOut: boolean; readonly cancelled: boolean; readonly stdout: string; readonly stdoutBase64?: string; readonly stderr: string; readonly truncated: boolean}> {
  let command = options.program;
  let args = [...options.args];
  if (options.offline) {
    try {
      const prepared = await offlineSandboxAdapterForPlatform().prepareOfflineBoundedProcess({
        program: options.program,
        args: options.args,
        cwd: options.cwd,
        isolatedTempDir: options.isolatedTempDir,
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
  return new Promise((resolve, reject) => {
    const baseEnv: NodeJS.ProcessEnv = options.envPath === undefined ? {...process.env} : {...process.env, PATH: options.envPath};
    if (options.isolatedTempDir !== undefined) {
      baseEnv.HOME = options.isolatedTempDir;
      baseEnv.TMPDIR = options.isolatedTempDir;
    }
    const child = spawn(command, args, {
      cwd: options.cwd,
      shell: false,
      env: baseEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let totalBytes = 0;
    let truncated = false;
    let timedOut = false;
    let cancelled = false;
    let settled = false;

    const killGroup = () => {
      if (child.pid === undefined) return;
      try {
        if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch { /* process may already have exited */ }
    };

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
              timeoutMs: 2_000, maxOutputBytes: 4096, offline: true, envPath, signal: context.signal,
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
            } else {
              throw new ParticipantError('invalid_input', '路径变量键值无效。');
            }
          }
        }
        const expandedArgs = (rawArgs as readonly string[]).map(arg => arg.replace(/\$\{pathVar:([A-Z][A-Z0-9_]{0,31})\}/gu, (_m, key: string) => {
          const target = resolvedVars.get(key);
          if (target === undefined) throw new ParticipantError('invalid_input', `未声明的路径变量：${key}`);
          return target;
        }));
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
        const dirs = await systemSearchDirs();
        const resolved = (await resolveExecutable(program, dirs)) ?? program;
        const outcome = await runBoundedProcess({
          program: resolved, args: expandedArgs, cwd, timeoutMs, maxOutputBytes, offline,
          envPath: dirs.join(path.delimiter), isolatedTempDir, binaryStdout, signal: context.signal,
        });
        return record.returnPathVars === true
          ? {...outcome, resolvedPathVars: Object.fromEntries(resolvedVars)}
          : outcome;
      },
    },
  });
}
