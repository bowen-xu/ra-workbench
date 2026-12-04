import {spawn} from 'node:child_process';
import {isIP} from 'node:net';
import {lstat, mkdir, open, readdir, readFile, realpath, rename, stat, unlink} from 'node:fs/promises';
import path from 'node:path';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {StoredObjectRead, StoredObjectReadError} from '../../content/stored-read.mts';
import {MetadataHttp} from '../../runtime-plugins/metadata-http.mts';
import {
  ParticipantError,
  optionalPayloadString,
  requirePayloadObject,
  requirePayloadString,
  type PluginParticipantRegistry,
} from './index.mts';
import {assertNoSymlinks, resolveWorkspaceScope, validateRelative} from './core-workspace.mts';

const SHA256_RE = /^[0-9a-f]{64}$/u;
const MAX_HTTP_BYTES = 4 * 1024 * 1024;
const MAX_REVEAL_ITEMS = 50;

export function assertUnmanagedDestination(dataDir: string, destinationPath: string): string {
  const trimmed = destinationPath.trim();
  if (!path.isAbsolute(trimmed) || trimmed.includes('\0')) {
    throw new ParticipantError('invalid_input', '目标导出路径必须是绝对路径。');
  }
  const resolvedData = path.resolve(dataDir);
  const resolvedDest = path.resolve(trimmed);
  if (resolvedDest === resolvedData || resolvedDest.startsWith(`${resolvedData}${path.sep}`)) {
    throw new ParticipantError('unsafe_path', '不允许导出到应用托管数据目录内部。');
  }
  return resolvedDest;
}

export async function pickAvailableDestination(destinationPath: string, renameOnConflict: boolean): Promise<string> {
  if (!renameOnConflict) {
    if (await lstat(destinationPath).then(() => true, () => false)) {
      throw new ParticipantError('file_conflict', '目标导出路径已存在。');
    }
    return destinationPath;
  }
  if (!await lstat(destinationPath).then(() => true, () => false)) return destinationPath;
  const dir = path.dirname(destinationPath);
  const ext = path.extname(destinationPath);
  const stem = path.basename(destinationPath, ext);
  for (let n = 2; n <= 999; n += 1) {
    const candidate = path.join(dir, `${stem} (${n})${ext}`);
    if (!await lstat(candidate).then(() => true, () => false)) return candidate;
  }
  throw new ParticipantError('file_conflict', '无法为导出文件分配不冲突的文件名。');
}

export async function writeExternalAtomically(destinationPath: string, bytes: Uint8Array): Promise<void> {
  const parent = path.dirname(destinationPath);
  const parentInfo = await stat(parent).catch(() => undefined);
  if (parentInfo === undefined || !parentInfo.isDirectory()) {
    throw new ParticipantError('invalid_input', '目标导出目录不存在。');
  }
  const temp = path.join(parent, `.ra-export-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
  try {
    await using handle = await open(temp, 'wx', 0o644);
    await handle.writeFile(bytes);
    await handle.sync();
    await rename(temp, destinationPath);
  } catch (cause) {
    await unlink(temp).catch(() => undefined);
    throw new ParticipantError('storage_error', `外部文件写出失败：${cause instanceof Error ? cause.message : String(cause)}`);
  }
}

async function defaultRevealInFileManager(paths: readonly string[]): Promise<void> {
  if (process.platform === 'darwin') {
    await new Promise<void>((resolve, reject) => {
      const child = spawn('/usr/bin/open', ['-R', ...paths], {stdio: 'ignore'});
      child.on('error', reject);
      child.on('close', code => code === 0 ? resolve() : reject(new Error(`open exited with code ${String(code)}`)));
    });
    return;
  }
  throw new ParticipantError('platform_unsupported', '当前平台暂不支持在文件管理器中定位文件。');
}

function validateMetadataUrl(rawUrl: string): URL {
  let parsed: URL;
  try {parsed = new URL(rawUrl);} catch {throw new ParticipantError('invalid_input', '元数据请求地址无效。');}
  if (parsed.username !== '' || parsed.password !== '') {
    throw new ParticipantError('invalid_input', '元数据请求地址不允许携带凭据。');
  }
  if (parsed.protocol === 'https:') return parsed;
  if (parsed.protocol === 'http:') {
    const host = parsed.hostname.replace(/^\[|\]$/gu, '');
    const family = isIP(host);
    const loopback = family === 4 ? host.split('.')[0] === '127' : family === 6 && host === '::1';
    if (loopback) return parsed;
  }
  throw new ParticipantError('invalid_input', '元数据请求只允许 HTTPS 或无认证回环 HTTP 地址。');
}

/** Generic Core OS reveal (`core.os`), safe metadata HTTP (`core.http`),
 * and external user-path workspace export (`core.external-files`) participants. */
export function registerCoreIoParticipants(registry: PluginParticipantRegistry): void {
  registry.register('core.os', {
    revealContentObjects: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '文件定位请求无效。');
        const raw = record.sha256s;
        if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_REVEAL_ITEMS
          || raw.some(item => typeof item !== 'string' || !SHA256_RE.test(item))) {
          throw new ParticipantError('invalid_input', '待定位内容摘要列表无效。');
        }
        const contentDir = context.store.contentDirectory();
        const paths: string[] = [];
        for (const sha256 of [...new Set(raw as string[])]) {
          const row = await context.db.get<{relative_path: string}>(
            'select relative_path from content_objects where sha256 = ?1',
            sha256,
          );
          if (row === undefined) throw new ParticipantError('not_found', '内容对象不存在。');
          try {
            const reader = await StoredObjectRead.resolve(contentDir, String(row.relative_path));
            paths.push(reader.intoLegacyPath());
          } catch (cause) {
            if (cause instanceof StoredObjectReadError && cause.kind === 'missing_file') {
              throw new ParticipantError('not_found', '内容对象文件已不存在。');
            }
            throw new ParticipantError('storage_error', '内容对象路径校验失败。');
          }
        }
        if (context.revealFiles !== undefined) {
          await context.revealFiles(contentDir, paths);
        } else {
          await defaultRevealInFileManager(paths);
        }
        return {revealedCount: paths.length};
      },
    },
  });

  registry.register('core.http', {
    getMetadata: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '元数据 HTTP 请求无效。');
        const url = validateMetadataUrl(requirePayloadString(record, 'url', '请求地址无效。'));
        const accept = requirePayloadString(record, 'accept', 'Accept 请求头无效。');
        if (accept.length === 0 || accept.length > 256 || !/^[\t\x20-\x7e]+$/u.test(accept)) {
          throw new ParticipantError('invalid_input', 'Accept 请求头格式无效。');
        }
        const rawMax = record.maxBytes;
        const maxBytes = rawMax === undefined ? 2 * 1024 * 1024
          : typeof rawMax === 'number' && Number.isSafeInteger(rawMax) && rawMax >= 1 && rawMax <= MAX_HTTP_BYTES
            ? rawMax : (() => {throw new ParticipantError('invalid_input', 'HTTP 响应大小上限无效。');})();
        await using client = MetadataHttp.new();
        const res = await client.get(url, accept, maxBytes, context.signal);
        if ('Ok' in res) return {ok: true, ...res.Ok};
        return {ok: false, error: res.Err as unknown as JsonValue};
      },
    },
  });

  registry.register('core.external-files', {
    exportWorkspaceFile: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '工作区文件导出请求无效。');
        const relativePath = validateRelative(requirePayloadString(record, 'relativePath', '工作区文件路径无效。'));
        const destBase = assertUnmanagedDestination(
          context.store.dataDirectory(),
          requirePayloadString(record, 'destinationPath', '目标导出路径无效。'),
        );
        const renameOnConflict = record.renameOnConflict !== false;
        const root = await resolveWorkspaceScope(context, record, false);
        const full = await assertNoSymlinks(root, relativePath);
        const info = await stat(full).catch(() => undefined);
        if (info === undefined || !info.isFile()) throw new ParticipantError('not_found', '工作区文件不存在。');
        const bytes = await readFile(full);
        const destinationPath = await pickAvailableDestination(destBase, renameOnConflict);
        await writeExternalAtomically(destinationPath, bytes);
        return {destinationPath, fileCount: 1, byteSize: bytes.byteLength};
      },
    },
    exportWorkspaceDirectory: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '工作区目录导出请求无效。');
        const subpath = validateRelative(optionalPayloadString(record, 'subpath', '源子路径无效。') ?? '', true);
        const destBase = assertUnmanagedDestination(
          context.store.dataDirectory(),
          requirePayloadString(record, 'destinationPath', '目标导出路径无效。'),
        );
        const renameOnConflict = record.renameOnConflict !== false;
        const root = await resolveWorkspaceScope(context, record, false);
        const sourceRoot = await assertNoSymlinks(root, subpath);
        const exists = await stat(sourceRoot).then(info => info.isDirectory(), () => false);
        if (!exists) throw new ParticipantError('not_found', '工作区目录不存在。');
        const destinationPath = await pickAvailableDestination(destBase, renameOnConflict);
        const parentInfo = await stat(path.dirname(destinationPath)).catch(() => undefined);
        if (parentInfo === undefined || !parentInfo.isDirectory()) {
          throw new ParticipantError('invalid_input', '目标导出上级目录不存在。');
        }
        await mkdir(destinationPath, {recursive: false});
        let fileCount = 0;
        let byteSize = 0;
        const copyTree = async (srcDir: string, dstDir: string): Promise<void> => {
          for (const item of await readdir(srcDir, {withFileTypes: true})) {
            if (item.name.startsWith('.ra-tmp-') || item.name.endsWith('.ra-tmp')) continue;
            const src = path.join(srcDir, item.name);
            const dst = path.join(dstDir, item.name);
            const info = await lstat(src);
            if (info.isSymbolicLink()) throw new ParticipantError('unsafe_path', '工作区不允许符号链接。');
            if (info.isDirectory()) {
              await mkdir(dst, {recursive: true});
              await copyTree(src, dst);
            } else if (info.isFile()) {
              const bytes = await readFile(src);
              await writeExternalAtomically(dst, bytes);
              fileCount += 1;
              byteSize += bytes.byteLength;
            }
          }
        };
        await copyTree(await realpath(sourceRoot), destinationPath);
        return {destinationPath, fileCount, byteSize};
      },
    },
  });
}
