import {spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, unlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {
  ParticipantError,
  optionalPayloadString,
  requirePayloadObject,
  requirePayloadString,
  type PluginParticipantRegistry,
} from './index.mts';

const SCOPE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const PROGRAM_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/u;
const VERSION_FLAGS = new Set(['-v', '-V', '--version', '-version']);
const MAX_TEXT_BYTES = 8 * 1024 * 1024;
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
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

function validateRelative(raw: string, allowEmpty = false): string {
  if (raw === '' && allowEmpty) return '';
  if (raw === '' || raw.includes('\0') || raw.includes('\\') || raw.startsWith('/') || raw.endsWith('/')) {
    throw new ParticipantError('invalid_input', '工作区相对路径无效。');
  }
  const parts = raw.split('/');
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') {
      throw new ParticipantError('invalid_input', '工作区相对路径不允许遍历或空段。');
    }
  }
  return parts.join('/');
}

async function resolveScopeRoot(baseDir: string, pluginId: string, scope: string, create: boolean): Promise<string> {
  if (!SCOPE_RE.test(scope)) throw new ParticipantError('invalid_input', '工作区作用域标识无效。');
  const root = path.join(baseDir, pluginId, scope);
  if (create) await mkdir(root, {recursive: true});
  const exists = await stat(root).then(info => info.isDirectory(), () => false);
  if (!exists) return root;
  return realpath(root);
}

async function assertNoSymlinks(root: string, relativePath: string): Promise<string> {
  if (relativePath === '') return root;
  let current = root;
  for (const part of relativePath.split('/')) {
    current = path.join(current, part);
    const info = await lstat(current).catch(() => undefined);
    if (info !== undefined && info.isSymbolicLink()) {
      throw new ParticipantError('unsafe_path', '工作区不允许符号链接。');
    }
  }
  const normalized = path.relative(root, current);
  if (normalized === '..' || normalized.startsWith(`..${path.sep}`) || path.isAbsolute(normalized)) {
    throw new ParticipantError('unsafe_path', '目标路径超出工作区范围。');
  }
  return current;
}

function runBoundedProcess(options: {
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly offline: boolean;
  readonly envPath?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<{readonly exitCode: number | null; readonly timedOut: boolean; readonly cancelled: boolean; readonly stdout: string; readonly stderr: string; readonly truncated: boolean}> {
  return new Promise((resolve, reject) => {
    const useSandbox = options.offline && process.platform === 'darwin';
    const command = useSandbox ? '/usr/bin/sandbox-exec' : options.program;
    const args = useSandbox
      ? ['-p', '(version 1)(allow default)(deny network*)', options.program, ...options.args]
      : [...options.args];
    const child = spawn(command, args, {
      cwd: options.cwd,
      shell: false,
      env: options.envPath === undefined ? process.env : {...process.env, PATH: options.envPath},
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
    child.on('close', code => finish(() => resolve({
      exitCode: code,
      timedOut,
      cancelled,
      stdout: Buffer.concat(outChunks).toString('utf8'),
      stderr: Buffer.concat(errChunks).toString('utf8'),
      truncated,
    })));
  });
}

/** Generic plugin-scoped workspace filesystem (`core.workspace-files`) and
 * bounded direct-exec child-process runner (`core.process`). */
export function registerCoreWorkspaceParticipants(registry: PluginParticipantRegistry): void {
  registry.register('core.workspace-files', {
    list: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '工作区列举请求无效。');
        const scope = requirePayloadString(record, 'scope', '工作区作用域无效。');
        const root = await resolveScopeRoot(context.store.pluginWorkspacesDirectory(), context.pluginId, scope, false);
        const exists = await stat(root).then(info => info.isDirectory(), () => false);
        if (!exists) return {entries: []};
        const entries: {readonly relativePath: string; readonly kind: 'file' | 'directory'; readonly byteSize: number}[] = [];
        const walk = async (dir: string, prefix: string): Promise<void> => {
          const items = (await readdir(dir, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name));
          for (const item of items) {
            const rel = prefix === '' ? item.name : `${prefix}/${item.name}`;
            const full = path.join(dir, item.name);
            const info = await lstat(full);
            if (info.isSymbolicLink()) throw new ParticipantError('unsafe_path', '工作区不允许符号链接。');
            if (info.isDirectory()) {
              entries.push({relativePath: rel, kind: 'directory', byteSize: 0});
              await walk(full, rel);
            } else if (info.isFile()) {
              entries.push({relativePath: rel, kind: 'file', byteSize: info.size});
            }
          }
        };
        await walk(root, '');
        return {entries};
      },
    },
    readText: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '工作区文件读取请求无效。');
        const scope = requirePayloadString(record, 'scope', '工作区作用域无效。');
        const relativePath = validateRelative(requirePayloadString(record, 'relativePath', '文件路径无效。'));
        const root = await resolveScopeRoot(context.store.pluginWorkspacesDirectory(), context.pluginId, scope, false);
        const full = await assertNoSymlinks(root, relativePath);
        const info = await stat(full).catch(() => undefined);
        if (info === undefined || !info.isFile()) throw new ParticipantError('not_found', '工作区文件不存在。');
        if (info.size > MAX_TEXT_BYTES) throw new ParticipantError('file_too_large', '文本文件超过 8 MiB 限制。');
        const bytes = await readFile(full);
        let content: string;
        try {content = new TextDecoder('utf-8', {fatal: true}).decode(bytes);}
        catch {throw new ParticipantError('unsupported_encoding', '文件不是有效的 UTF-8 文本。');}
        return {
          relativePath,
          content,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          byteSize: bytes.byteLength,
        };
      },
    },
    writeText: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '工作区文件写入请求无效。');
        const scope = requirePayloadString(record, 'scope', '工作区作用域无效。');
        const relativePath = validateRelative(requirePayloadString(record, 'relativePath', '文件路径无效。'));
        const content = requirePayloadString(record, 'content', '文件内容无效。');
        const expectedSha256 = optionalPayloadString(record, 'expectedSha256', '预期摘要无效。');
        const bytes = Buffer.from(content, 'utf8');
        if (bytes.byteLength > MAX_TEXT_BYTES) throw new ParticipantError('file_too_large', '文本文件超过 8 MiB 限制。');
        const root = await resolveScopeRoot(context.store.pluginWorkspacesDirectory(), context.pluginId, scope, true);
        const full = await assertNoSymlinks(root, relativePath);
        if (expectedSha256 !== null) {
          const current = await readFile(full).catch(() => undefined);
          const currentSha = current === undefined ? null : createHash('sha256').update(current).digest('hex');
          if (currentSha !== expectedSha256) throw new ParticipantError('file_conflict', '工作区文件已被修改，请重新载入后再保存。');
        }
        await mkdir(path.dirname(full), {recursive: true});
        const temp = `${full}.tmp-${randomUUID()}`;
        try {
          await writeFile(temp, bytes, {mode: 0o600});
          await rename(temp, full);
        } catch (cause) {
          await unlink(temp).catch(() => undefined);
          throw new ParticipantError('storage_error', `工作区文件写入失败：${cause instanceof Error ? cause.message : String(cause)}`);
        }
        return {relativePath, sha256: createHash('sha256').update(bytes).digest('hex'), byteSize: bytes.byteLength};
      },
    },
    createDirectory: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '创建目录请求无效。');
        const scope = requirePayloadString(record, 'scope', '工作区作用域无效。');
        const relativePath = validateRelative(requirePayloadString(record, 'relativePath', '目录路径无效。'));
        const root = await resolveScopeRoot(context.store.pluginWorkspacesDirectory(), context.pluginId, scope, true);
        const full = await assertNoSymlinks(root, relativePath);
        await mkdir(full, {recursive: true});
        return {relativePath};
      },
    },
    rename: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '重命名路径请求无效。');
        const scope = requirePayloadString(record, 'scope', '工作区作用域无效。');
        const fromPath = validateRelative(requirePayloadString(record, 'fromPath', '原路径无效。'));
        const toPath = validateRelative(requirePayloadString(record, 'toPath', '目标路径无效。'));
        const root = await resolveScopeRoot(context.store.pluginWorkspacesDirectory(), context.pluginId, scope, false);
        const source = await assertNoSymlinks(root, fromPath);
        const target = await assertNoSymlinks(root, toPath);
        if (await lstat(source).then(() => false, () => true)) throw new ParticipantError('not_found', '原工作区路径不存在。');
        await mkdir(path.dirname(target), {recursive: true});
        await rename(source, target);
        return {fromPath, toPath};
      },
    },
    remove: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '删除路径请求无效。');
        const scope = requirePayloadString(record, 'scope', '工作区作用域无效。');
        const relativePath = validateRelative(requirePayloadString(record, 'relativePath', '文件路径无效。'), true);
        const root = await resolveScopeRoot(context.store.pluginWorkspacesDirectory(), context.pluginId, scope, false);
        const full = await assertNoSymlinks(root, relativePath);
        await rm(full, {recursive: true, force: true});
        return {removed: true};
      },
    },
  });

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
        const scope = requirePayloadString(record, 'scope', '工作区作用域无效。');
        const cwdRelative = validateRelative(optionalPayloadString(record, 'cwdRelative', '工作目录路径无效。') ?? '', true);
        const root = await resolveScopeRoot(context.store.pluginWorkspacesDirectory(), context.pluginId, scope, true);
        const cwd = await assertNoSymlinks(root, cwdRelative);
        await mkdir(cwd, {recursive: true});
        const rawTimeout = record.timeoutMs;
        const timeoutMs = rawTimeout === undefined ? DEFAULT_TIMEOUT_MS
          : typeof rawTimeout === 'number' && Number.isSafeInteger(rawTimeout) && rawTimeout >= 100 && rawTimeout <= MAX_TIMEOUT_MS
            ? rawTimeout : (() => {throw new ParticipantError('invalid_input', '进程超时必须在 100ms 到 120000ms 之间。');})();
        const rawMaxBytes = record.maxOutputBytes;
        const maxOutputBytes = rawMaxBytes === undefined ? DEFAULT_OUTPUT_BYTES
          : typeof rawMaxBytes === 'number' && Number.isSafeInteger(rawMaxBytes) && rawMaxBytes >= 256 && rawMaxBytes <= MAX_OUTPUT_BYTES
            ? rawMaxBytes : (() => {throw new ParticipantError('invalid_input', '输出上限必须在 256B 到 4MiB 之间。');})();
        const offline = record.offline === undefined ? true : typeof record.offline === 'boolean'
          ? record.offline : (() => {throw new ParticipantError('invalid_input', 'offline 标志必须为布尔值。');})();
        const dirs = await systemSearchDirs();
        const resolved = (await resolveExecutable(program, dirs)) ?? program;
        return runBoundedProcess({
          program: resolved, args: rawArgs as readonly string[], cwd, timeoutMs, maxOutputBytes, offline,
          envPath: dirs.join(path.delimiter), signal: context.signal,
        });
      },
    },
  });
}
