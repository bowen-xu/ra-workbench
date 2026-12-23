import {createHash, randomUUID} from 'node:crypto';
import {lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat, unlink, utimes} from 'node:fs/promises';
import type {BigIntStats} from 'node:fs';
import path from 'node:path';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {
  CORE_BINARY_RESULT_TOKEN_KEY,
  ParticipantError,
  optionalPayloadString,
  requirePayloadObject,
  requirePayloadString,
  type ParticipantContext,
  type PluginParticipantRegistry,
} from './index.mts';

const SCOPE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const ADOPTED_ROOT_RE = /^[a-z][a-z0-9_]{0,63}$/u;
const MAX_TEXT_BYTES = 8 * 1024 * 1024;
/** Single-frame inline base64 cap: 11 MiB raw (~14.67 MiB base64) stays safely inside the 16 MiB backend frame limit. */
const MAX_BINARY_BYTES = 11 * 1024 * 1024;
const MAX_READ_BINARY_BYTES = 256 * 1024 * 1024;

export function validateRelative(raw: string, allowEmpty = false): string {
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

async function resolveScopeUnder(baseDir: string, scope: string, create: boolean): Promise<string> {
  if (!SCOPE_RE.test(scope)) throw new ParticipantError('invalid_input', '工作区作用域标识无效。');
  const root = path.join(baseDir, scope);
  if (create) await mkdir(root, {recursive: true});
  const exists = await stat(root).then(info => info.isDirectory(), () => false);
  if (!exists) return root;
  return realpath(root);
}

/** Resolves a plugin workspace scope either inside `plugin-workspaces/<pluginId>/<scope>`
 * or inside a legacy top-level data directory whose name matches a SQL table
 * owned by the calling plugin in `plugin_data_adoptions`. */
export async function resolveWorkspaceScope(
  context: ParticipantContext,
  record: {readonly [key: string]: JsonValue},
  create: boolean,
  scopeField = 'scope',
  adoptedField = 'adoptedRoot',
): Promise<string> {
  const scope = requirePayloadString(record, scopeField, '工作区作用域无效。');
  const adoptedRoot = optionalPayloadString(record, adoptedField, '接管根目录无效。');
  if (adoptedRoot !== null) {
    if (!ADOPTED_ROOT_RE.test(adoptedRoot)) {
      throw new ParticipantError('workspace_root_denied', '不允许访问未接管的根目录。');
    }
    const owned = await context.db.get<{present: number | bigint}>(
      'select 1 as present from plugin_data_adoptions where plugin_id = ?1 and table_name = ?2',
      context.pluginId,
      adoptedRoot,
    );
    if (owned === undefined) {
      throw new ParticipantError('workspace_root_denied', '插件未接管所请求的工作区根目录。');
    }
    return resolveScopeUnder(path.join(context.store.dataDirectory(), adoptedRoot), scope, create);
  }
  return resolveScopeUnder(path.join(context.store.pluginWorkspacesDirectory(), context.pluginId), scope, create);
}

export async function assertNoSymlinks(root: string, relativePath: string): Promise<string> {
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

async function assertTreeNoSymlinks(dir: string): Promise<void> {
  const info = await lstat(dir).catch(() => undefined);
  if (info === undefined) return;
  if (info.isSymbolicLink()) throw new ParticipantError('unsafe_path', '工作区不允许符号链接。');
  if (!info.isDirectory()) return;
  for (const entry of await readdir(dir, {withFileTypes: true})) {
    const child = path.join(dir, entry.name);
    const childInfo = await lstat(child);
    if (childInfo.isSymbolicLink()) throw new ParticipantError('unsafe_path', '工作区不允许符号链接。');
    if (childInfo.isDirectory()) await assertTreeNoSymlinks(child);
  }
}

async function atomicWriteBytes(full: string, bytes: Buffer): Promise<void> {
  const parent = path.dirname(full);
  await mkdir(parent, {recursive: true});
  const temp = path.join(parent, `.ra-tmp-${randomUUID()}`);
  try {
    {
      await using handle = await open(temp, 'wx', 0o600);
      await handle.writeFile(bytes);
      await handle.sync();
    }
    await rename(temp, full);
  } catch (cause) {
    await unlink(temp).catch(() => undefined);
    throw new ParticipantError('storage_error', `工作区文件写入失败：${cause instanceof Error ? cause.message : String(cause)}`);
  }
}

/** Generic plugin-scoped workspace filesystem (`core.workspace-files`). */
export function registerCoreWorkspaceParticipants(registry: PluginParticipantRegistry): void {
  registry.register('core.workspace-files', {
    list: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '工作区列举请求无效。');
        const includeHash = record.includeHash === true;
        const shallow = record.shallow === true;
        const rawTmpPrefix = optionalPayloadString(record, 'includeTmpPrefix', '临时文件前缀无效。');
        const includeTmpPrefix = rawTmpPrefix === null ? null
          : /^\.ra-tmp-[A-Za-z0-9._-]{1,64}$/u.test(rawTmpPrefix) ? rawTmpPrefix
            : (() => {throw new ParticipantError('invalid_input', '临时文件前缀无效。');})();
        const subpath = validateRelative(optionalPayloadString(record, 'subpath', '工作区子路径无效。') ?? '', true);
        const root = await resolveWorkspaceScope(context, record, false);
        const base = await assertNoSymlinks(root, subpath);
        const exists = await stat(base).then(info => info.isDirectory(), () => false);
        if (!exists) return {entries: []};
        const entries: JsonValue[] = [];
        const walk = async (dir: string, prefix: string): Promise<void> => {
          const items = (await readdir(dir, {withFileTypes: true})).sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)));
          for (const item of items) {
            const matchedTmp = includeTmpPrefix !== null && item.name.startsWith(includeTmpPrefix);
            if (!matchedTmp && (item.name.startsWith('.ra-tmp-') || item.name.endsWith('.ra-tmp'))) continue;
            const rel = prefix === '' ? item.name : `${prefix}/${item.name}`;
            const full = path.join(dir, item.name);
            const info = await lstat(full);
            if (info.isSymbolicLink()) throw new ParticipantError('unsafe_path', '工作区不允许符号链接。');
            if (info.isDirectory()) {
              entries.push({relativePath: rel, kind: 'directory', byteSize: 0, modifiedAt: info.mtime.toISOString()});
              if (!shallow) await walk(full, rel);
            } else if (info.isFile()) {
              let sha256: string | undefined;
              if (includeHash) {
                const bytes = await readFile(full);
                sha256 = createHash('sha256').update(bytes).digest('hex');
              }
              entries.push({
                relativePath: rel, kind: 'file', byteSize: info.size, modifiedAt: info.mtime.toISOString(),
                ...(sha256 === undefined ? {} : {sha256}),
              });
            }
          }
        };
        await walk(base, '');
        return {entries};
      },
    },
    readText: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '工作区文件读取请求无效。');
        const relativePath = validateRelative(requirePayloadString(record, 'relativePath', '文件路径无效。'));
        const root = await resolveWorkspaceScope(context, record, false);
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
          modifiedAt: info.mtime.toISOString(),
        };
      },
    },
    /** The filesystem identity of a workspace path (plan 5.18, fourth step, seventh
     * slice): the canonical path and the device and node of the directory or file,
     * which a package matches against the trust record Core keeps for the resource's
     * instruction workspace. The path is checked the way every read is. */
    identity: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '工作区身份请求无效。');
        const relativePath = validateRelative(optionalPayloadString(record, 'relativePath', '工作区子路径无效。') ?? '', true);
        const root = await resolveWorkspaceScope(context, record, false);
        const full = await assertNoSymlinks(await realpath(root), relativePath);
        const info = await stat(full).catch(() => undefined);
        if (info === undefined) throw new ParticipantError('not_found', '工作区路径不存在。');
        return {canonicalPath: full, device: info.dev.toString(), inode: info.ino.toString()};
      },
    },
    writeText: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '工作区文件写入请求无效。');
        const relativePath = validateRelative(requirePayloadString(record, 'relativePath', '文件路径无效。'));
        const content = requirePayloadString(record, 'content', '文件内容无效。');
        const expectedSha256 = optionalPayloadString(record, 'expectedSha256', '预期摘要无效。');
        const createOnly = record.createOnly === true;
        const bytes = Buffer.from(content, 'utf8');
        if (bytes.byteLength > MAX_TEXT_BYTES) throw new ParticipantError('file_too_large', '文本文件超过 8 MiB 限制。');
        const root = await resolveWorkspaceScope(context, record, true);
        const full = await assertNoSymlinks(root, relativePath);
        if (createOnly && await lstat(full).then(() => true, () => false)) {
          throw new ParticipantError('file_conflict', '目标工作区文件已存在。');
        }
        if (expectedSha256 !== null) {
          const current = await readFile(full).catch(() => undefined);
          const currentSha = current === undefined ? null : createHash('sha256').update(current).digest('hex');
          if (currentSha !== expectedSha256) throw new ParticipantError('file_conflict', '工作区文件已被修改，请重新载入后再保存。');
        }
        await atomicWriteBytes(full, bytes);
        const info = await stat(full);
        return {
          relativePath,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          byteSize: bytes.byteLength,
          modifiedAt: info.mtime.toISOString(),
        };
      },
    },
    readBytes: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '工作区二进制读取请求无效。');
        const relativePath = validateRelative(requirePayloadString(record, 'relativePath', '文件路径无效。'));
        const root = await resolveWorkspaceScope(context, record, false);
        const full = await assertNoSymlinks(root, relativePath);
        const info = await stat(full).catch(() => undefined);
        if (info === undefined || !info.isFile()) throw new ParticipantError('not_found', '工作区文件不存在。');
        const requestedMax = record.maxBytes;
        const limit = typeof requestedMax === 'number' && Number.isSafeInteger(requestedMax) && requestedMax > 0
          ? Math.min(requestedMax, MAX_BINARY_BYTES)
          : MAX_BINARY_BYTES;
        if (info.size > limit) throw new ParticipantError('file_too_large', '文件超过单帧读取上限。');
        const bytes = await readFile(full);
        return {
          relativePath,
          bytesBase64: bytes.toString('base64'),
          sha256: createHash('sha256').update(bytes).digest('hex'),
          byteSize: bytes.byteLength,
        };
      },
    },
    openBinaryResult: {
      access: 'read',
      async handle(context, payload) {
        if (context.stageBinaryResult === undefined) {
          throw new ParticipantError('invalid_input', '当前操作不支持二进制直传返回。');
        }
        const record = requirePayloadObject(payload, '工作区二进制直传请求无效。');
        const relativePath = validateRelative(requirePayloadString(record, 'relativePath', '文件路径无效。'));
        const rawMax = record.maxBytes;
        const maxBytes = rawMax === undefined ? MAX_READ_BINARY_BYTES
          : typeof rawMax === 'number' && Number.isSafeInteger(rawMax) && rawMax > 0 && rawMax <= MAX_READ_BINARY_BYTES
            ? rawMax : (() => {throw new ParticipantError('invalid_input', '读取大小上限无效。');})();
        const requirePrefixBase64 = optionalPayloadString(record, 'requirePrefixBase64', '魔数前缀无效。');
        const root = await resolveWorkspaceScope(context, record, false);
        const full = await assertNoSymlinks(root, relativePath);
        const info = await lstat(full).catch(() => undefined);
        if (info === undefined) throw new ParticipantError('not_found', '工作区文件不存在。');
        if (info.isSymbolicLink()) throw new ParticipantError('unsafe_path', '工作区不允许符号链接。');
        if (!info.isFile()) throw new ParticipantError('not_found', '工作区文件不存在。');
        if (info.size > maxBytes) throw new ParticipantError('file_too_large', '工作区文件超过读取大小上限。');
        if (requirePrefixBase64 !== null) {
          const prefix = Buffer.from(requirePrefixBase64, 'base64');
          const actual = Buffer.alloc(prefix.byteLength);
          if (prefix.byteLength > 0) {
            await using handle = await open(full, 'r');
            const {bytesRead} = await handle.read(actual, 0, prefix.byteLength, 0);
            if (bytesRead < prefix.byteLength || !actual.equals(prefix)) {
              throw new ParticipantError('invalid_file_format', '工作区文件格式头与要求不匹配。');
            }
          }
        }
        const token = context.stageBinaryResult(async () => {
          const verifiedFull = await assertNoSymlinks(root, relativePath);
          const verifiedInfo = await lstat(verifiedFull).catch(() => undefined);
          if (verifiedInfo === undefined || !verifiedInfo.isFile()) {
            throw new ParticipantError('not_found', '工作区文件不存在。');
          }
          if (verifiedInfo.isSymbolicLink()) {
            throw new ParticipantError('unsafe_path', '工作区不允许符号链接。');
          }
          if (verifiedInfo.size > maxBytes) {
            throw new ParticipantError('file_too_large', '工作区文件超过读取大小上限。');
          }
          const bytes = await readFile(verifiedFull);
          if (bytes.byteLength > maxBytes) {
            throw new ParticipantError('file_too_large', '工作区文件超过读取大小上限。');
          }
          return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        });
        return {
          [CORE_BINARY_RESULT_TOKEN_KEY]: token,
          relativePath,
          byteSize: info.size,
        };
      },
    },
    writeBytes: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '工作区二进制写入请求无效。');
        const relativePath = validateRelative(requirePayloadString(record, 'relativePath', '文件路径无效。'));
        const bytesBase64 = requirePayloadString(record, 'bytesBase64', '文件内容无效。');
        const bytes = Buffer.from(bytesBase64, 'base64');
        if (bytes.byteLength > MAX_BINARY_BYTES) throw new ParticipantError('file_too_large', '文件超过 11 MiB 单帧写入上限。');
        const root = await resolveWorkspaceScope(context, record, true);
        const full = await assertNoSymlinks(root, relativePath);
        await atomicWriteBytes(full, bytes);
        return {relativePath, sha256: createHash('sha256').update(bytes).digest('hex'), byteSize: bytes.byteLength};
      },
    },
    createDirectory: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '创建目录请求无效。');
        const relativePath = validateRelative(requirePayloadString(record, 'relativePath', '目录路径无效。'));
        const createOnly = record.createOnly === true;
        const root = await resolveWorkspaceScope(context, record, true);
        const full = await assertNoSymlinks(root, relativePath);
        if (createOnly && await lstat(full).then(() => true, () => false)) {
          throw new ParticipantError('file_conflict', '目标工作区目录已存在。');
        }
        await mkdir(full, {recursive: true});
        return {relativePath};
      },
    },
    rename: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '重命名路径请求无效。');
        const fromPath = validateRelative(requirePayloadString(record, 'fromPath', '原路径无效。'));
        const toPath = validateRelative(requirePayloadString(record, 'toPath', '目标路径无效。'));
        const kind = optionalPayloadString(record, 'kind', '路径类型无效。');
        const touchMtime = record.touchMtime === true;
        const root = await resolveWorkspaceScope(context, record, false);
        const source = await assertNoSymlinks(root, fromPath);
        const target = await assertNoSymlinks(root, toPath);
        const sourceInfo = await lstat(source).catch(() => undefined);
        if (sourceInfo === undefined) throw new ParticipantError('not_found', '原工作区路径不存在。');
        if (kind === 'file' && !sourceInfo.isFile()) throw new ParticipantError('not_found', '原工作区文件不存在。');
        if (kind === 'directory' && !sourceInfo.isDirectory()) throw new ParticipantError('not_found', '原工作区目录不存在。');
        const below = path.relative(source, target);
        if (below === '' || (below !== '..' && !below.startsWith(`..${path.sep}`) && !path.isAbsolute(below))) {
          throw new ParticipantError('file_conflict', '目标路径不能位于原目录内部。');
        }
        if (await lstat(target).then(() => true, () => false)) throw new ParticipantError('file_conflict', '目标工作区路径已存在。');
        await mkdir(path.dirname(target), {recursive: true});
        await rename(source, target);
        if (touchMtime && sourceInfo.isFile()) {
          const now = new Date();
          await utimes(target, now, now).catch(() => undefined);
        }
        return {fromPath, toPath};
      },
    },
    remove: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '删除路径请求无效。');
        const relativePath = validateRelative(requirePayloadString(record, 'relativePath', '文件路径无效。'), true);
        const mustExist = record.mustExist === true;
        const kind = optionalPayloadString(record, 'kind', '路径类型无效。');
        const root = await resolveWorkspaceScope(context, record, false);
        const full = await assertNoSymlinks(root, relativePath);
        const info = await lstat(full).catch(() => undefined);
        if (info === undefined) {
          if (mustExist) throw new ParticipantError('not_found', '工作区路径不存在。');
          return {removed: false};
        }
        if (kind === 'file' && !info.isFile()) throw new ParticipantError('not_found', '工作区文件不存在。');
        if (kind === 'directory' && !info.isDirectory()) throw new ParticipantError('not_found', '工作区目录不存在。');
        await assertTreeNoSymlinks(full);
        await rm(full, {recursive: true, force: true});
        return {removed: true};
      },
    },
    copyScope: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '工作区复制请求无效。');
        const subpath = validateRelative(optionalPayloadString(record, 'subpath', '源子路径无效。') ?? '', true);
        const targetSubpath = validateRelative(optionalPayloadString(record, 'targetSubpath', '目标子路径无效。') ?? '', true);
        const rawExt = record.excludeExtensions;
        const excludeExt = Array.isArray(rawExt) ? rawExt.filter((x): x is string => typeof x === 'string').map(x => x.toLowerCase()) : [];
        const rawDir = record.excludeDirectories;
        const excludeDir = new Set(Array.isArray(rawDir) ? rawDir.filter((x): x is string => typeof x === 'string').map(x => x.toLowerCase()) : []);
        const sourceScopeRoot = await resolveWorkspaceScope(context, record, false, 'scope', 'adoptedRoot');
        const targetScopeRoot = await resolveWorkspaceScope(context, record, true, 'targetScope', 'targetAdoptedRoot');
        const sourceRoot = await assertNoSymlinks(sourceScopeRoot, subpath);
        const targetRoot = await assertNoSymlinks(targetScopeRoot, targetSubpath);
        await assertTreeNoSymlinks(sourceRoot);
        await assertTreeNoSymlinks(targetRoot);
        const exists = await stat(sourceRoot).then(info => info.isDirectory(), () => false);
        if (!exists) throw new ParticipantError('not_found', '源工作区不存在。');
        const files: {readonly rel: string; readonly src: string; readonly dst: string}[] = [];
        const collect = async (srcDir: string, dstDir: string, prefix: string): Promise<void> => {
          await mkdir(dstDir, {recursive: true});
          for (const item of await readdir(srcDir, {withFileTypes: true})) {
            if (item.name.startsWith('.ra-tmp-') || item.name.endsWith('.ra-tmp')) continue;
            const lowerName = item.name.toLowerCase();
            const rel = prefix === '' ? item.name : `${prefix}/${item.name}`;
            const src = path.join(srcDir, item.name);
            const dst = path.join(dstDir, item.name);
            const info = await lstat(src);
            if (info.isSymbolicLink()) throw new ParticipantError('unsafe_path', '工作区不允许符号链接。');
            if (info.isDirectory()) {
              if (excludeDir.has(lowerName)) continue;
              await collect(src, dst, rel);
            } else if (info.isFile()) {
              if (lowerName === '.git' && excludeDir.has('.git')) continue;
              const lowerRel = rel.toLowerCase();
              if (excludeExt.some(ext => lowerRel.endsWith(ext))) continue;
              files.push({rel, src, dst});
            }
          }
        };
        await collect(sourceRoot, targetRoot, '');
        files.sort((a, b) => Buffer.compare(Buffer.from(a.rel), Buffer.from(b.rel)));
        const hasher = createHash('sha256');
        for (const file of files) {
          const bytes = await readFile(file.src);
          await atomicWriteBytes(file.dst, bytes);
          hasher.update(file.rel).update(Buffer.from([0])).update(bytes).update(Buffer.from([0]));
        }
        return {copiedFiles: files.length, sha256: hasher.digest('hex')};
      },
    },
    manifestHash: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '工作区摘要计算请求无效。');
        const subpath = validateRelative(optionalPayloadString(record, 'subpath', '工作区子路径无效。') ?? '', true);
        const root = await resolveWorkspaceScope(context, record, false);
        const base = await assertNoSymlinks(root, subpath);
        const rawExt = record.excludeExtensions;
        const excludeExt = Array.isArray(rawExt) ? rawExt.filter((x): x is string => typeof x === 'string').map(x => x.toLowerCase()) : [];
        const rawDir = record.excludeDirectories;
        const excludeDir = new Set(Array.isArray(rawDir) ? rawDir.filter((x): x is string => typeof x === 'string').map(x => x.toLowerCase()) : []);
        const exists = await stat(base).then(info => info.isDirectory(), () => false);
        if (!exists) throw new ParticipantError('not_found', '工作区不存在。');
        const files: {readonly rel: string; readonly full: string}[] = [];
        const collect = async (dir: string, prefix: string): Promise<void> => {
          for (const item of await readdir(dir, {withFileTypes: true})) {
            if (item.name.startsWith('.ra-tmp-') || item.name.endsWith('.ra-tmp')) continue;
            const lowerName = item.name.toLowerCase();
            const rel = prefix === '' ? item.name : `${prefix}/${item.name}`;
            const full = path.join(dir, item.name);
            const info = await lstat(full);
            if (info.isSymbolicLink()) throw new ParticipantError('unsafe_path', '工作区不允许符号链接。');
            if (info.isDirectory()) {
              if (excludeDir.has(lowerName)) continue;
              await collect(full, rel);
            } else if (info.isFile()) {
              if (lowerName === '.git' && excludeDir.has('.git')) continue;
              const lowerRel = rel.toLowerCase();
              if (excludeExt.some(ext => lowerRel.endsWith(ext))) continue;
              files.push({rel, full});
            }
          }
        };
        await collect(base, '');
        files.sort((a, b) => Buffer.compare(Buffer.from(a.rel), Buffer.from(b.rel)));
        const hasher = createHash('sha256');
        for (const file of files) {
          hasher.update(file.rel).update(Buffer.from([0]));
          hasher.update(await readFile(file.full));
          hasher.update(Buffer.from([0]));
        }
        return {sha256: hasher.digest('hex'), fileCount: files.length};
      },
    },
    stat: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '工作区状态查询请求无效。');
        const relativePath = validateRelative(requirePayloadString(record, 'relativePath', '文件路径无效。'), true);
        const bounded = (field: string): number => {
          const value = record[field];
          return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? Math.min(value, 4096) : 0;
        };
        const headBytes = bounded('headBytes');
        const tailBytes = bounded('tailBytes');
        const identity = record.identity === true;
        const root = await resolveWorkspaceScope(context, record, false);
        const full = await assertNoSymlinks(root, relativePath);
        const info = await lstat(full, {bigint: true}).catch(() => undefined);
        if (info === undefined) return {exists: false};
        if (info.isSymbolicLink()) throw new ParticipantError('unsafe_path', '工作区不允许符号链接。');
        const modifiedAt = new Date(Number(info.mtimeMs)).toISOString();
        const identityFields = identity ? fileIdentity(info) : {};
        if (info.isDirectory()) return {exists: true, kind: 'directory', byteSize: 0, modifiedAt, ...identityFields};
        if (!info.isFile()) return {exists: false};
        const byteSize = Number(info.size);
        if (!Number.isSafeInteger(byteSize)) throw new ParticipantError('file_too_large', '文件超过单帧读取上限。');
        let headBase64: string | undefined;
        let tailBase64: string | undefined;
        if (headBytes > 0 || tailBytes > 0) {
          await using handle = await open(full, 'r');
          if (headBytes > 0) {
            const len = Math.min(headBytes, byteSize);
            const buf = Buffer.alloc(len);
            if (len > 0) await handle.read(buf, 0, len, 0);
            headBase64 = buf.toString('base64');
          }
          if (tailBytes > 0) {
            const len = Math.min(tailBytes, byteSize);
            const buf = Buffer.alloc(len);
            if (len > 0) await handle.read(buf, 0, len, Math.max(0, byteSize - len));
            tailBase64 = buf.toString('base64');
          }
        }
        const sha256 = record.withHash === true ? createHash('sha256').update(await readFile(full)).digest('hex') : undefined;
        return {
          exists: true, kind: 'file', byteSize, modifiedAt,
          ...(headBase64 === undefined ? {} : {headBase64}),
          ...(tailBase64 === undefined ? {} : {tailBase64}),
          ...(sha256 === undefined ? {} : {sha256}),
          ...identityFields,
        };
      },
    },
  });
}

/** dev/ino/len/mtime/ctime as exact decimal strings; seconds and
 * nanoseconds follow the original scoped text file identity split. */
function fileIdentity(info: BigIntStats): {readonly [key: string]: JsonValue} {
  const split = (ns: bigint): readonly [bigint, bigint] => {
    const nanoseconds = ((ns % 1_000_000_000n) + 1_000_000_000n) % 1_000_000_000n;
    return [(ns - nanoseconds) / 1_000_000_000n, nanoseconds];
  };
  const [mtime, mtimeNsec] = split(info.mtimeNs);
  const [ctime, ctimeNsec] = split(info.ctimeNs);
  return {
    dev: info.dev.toString(), ino: info.ino.toString(), len: info.size.toString(),
    mtime: mtime.toString(), mtimeNsec: mtimeNsec.toString(),
    ctime: ctime.toString(), ctimeNsec: ctimeNsec.toString(),
  };
}
