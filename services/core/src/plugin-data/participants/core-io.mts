import {spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {createReadStream, createWriteStream} from 'node:fs';
import {lstat, mkdir, open, readdir, readFile, realpath, rename, stat, unlink, writeFile} from 'node:fs/promises';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import path from 'node:path';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {StoredObjectRead, StoredObjectReadError} from '../../content/stored-read.mts';
import {APPLICATION_VERSION} from '../../build-metadata.mts';
import {checkSafeHttpUrl, MetadataHttp} from '../../runtime-plugins/metadata-http.mts';
import {
  ParticipantError,
  optionalPayloadString,
  requirePayloadObject,
  requirePayloadString,
  requireContentAccess,
  type PluginParticipantRegistry,
} from './index.mts';
import {assertNoSymlinks, resolveWorkspaceScope, validateRelative} from './core-workspace.mts';
import {readBoundedZip, writeBoundedZipAtomically, type ZipSourceEntry} from './core-zip.mts';
import {assertUnmanagedDestination, MAX_SINGLE_FILE_BYTES, pickAvailableDestination, writeExternalAtomically} from './core-destination.mts';
import {publishGeneratedDirectory} from './core-publish.mts';

const SHA256_RE = /^[0-9a-f]{64}$/u;
const MAX_HTTP_BYTES = 4 * 1024 * 1024;
const MAX_REVEAL_ITEMS = 50;
const MAX_IMPORT_FILES = 10_000;
const MAX_IMPORT_BYTES = 512 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024;
const DEFAULT_TEXT_MATCH_MAX_BYTES = 256 * 1024;
const MAX_TEXT_MATCH_BYTES = 1024 * 1024;

interface InspectTextMatchSpec {
  readonly extensions: readonly string[] | null;
  readonly contains: string;
  readonly maxBytes: number;
}

function parseInspectTextMatch(raw: JsonValue | undefined): InspectTextMatchSpec | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ParticipantError('invalid_input', '文本匹配选项无效。');
  }
  const obj = raw as {readonly [key: string]: JsonValue};
  const contains = requirePayloadString(obj, 'contains', '文本匹配内容无效。');
  if (contains.length === 0 || contains.length > 256 || contains.includes('\0')) {
    throw new ParticipantError('invalid_input', '文本匹配内容无效。');
  }
  let extensions: readonly string[] | null = null;
  if (obj.extensions !== undefined && obj.extensions !== null) {
    if (
      !Array.isArray(obj.extensions)
      || obj.extensions.length > 32
      || obj.extensions.some(ext => typeof ext !== 'string' || ext.length === 0 || ext.length > 32 || ext.includes('\0'))
    ) {
      throw new ParticipantError('invalid_input', '文本匹配扩展名列表无效。');
    }
    extensions = (obj.extensions as readonly string[]).map(ext => ext.toLowerCase());
  }
  const rawMax = obj.maxBytes;
  const maxBytes = rawMax === undefined ? DEFAULT_TEXT_MATCH_MAX_BYTES
    : typeof rawMax === 'number' && Number.isSafeInteger(rawMax) && rawMax >= 1 && rawMax <= MAX_TEXT_MATCH_BYTES
      ? rawMax : (() => {throw new ParticipantError('invalid_input', '文本匹配字节上限无效。');})();
  return {extensions, contains, maxBytes};
}

function matchesExtension(relativePath: string, extensions: readonly string[] | null): boolean {
  if (extensions === null) return true;
  const lower = relativePath.toLowerCase();
  return extensions.some(ext => lower.endsWith(ext));
}

function bytesContainText(bytes: Uint8Array, spec: InspectTextMatchSpec): boolean {
  const slice = bytes.byteLength > spec.maxBytes ? bytes.subarray(0, spec.maxBytes) : bytes;
  return new TextDecoder('utf-8', {fatal: false}).decode(slice).includes(spec.contains);
}

async function fileContainsText(fullPath: string, byteSize: number, spec: InspectTextMatchSpec): Promise<boolean> {
  const len = Math.min(byteSize, spec.maxBytes);
  if (len <= 0) return false;
  await using handle = await open(fullPath, 'r');
  const buf = Buffer.alloc(len);
  const {bytesRead} = await handle.read(buf, 0, len, 0);
  return bytesContainText(buf.subarray(0, bytesRead), spec);
}

/** A boolean option; any other value is a malformed request. */
function payloadFlag(record: {readonly [key: string]: JsonValue}, field: string): boolean {
  const value = record[field];
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw new ParticipantError('invalid_input', '外部路径选项无效。');
  return value;
}

/** The regular files below an external directory, in name order. Symbolic
 * links are refused. Unless asked for, dot-prefixed names and `__MACOSX`
 * directories are left out, as file dialogs and archives add them. */
async function listExternalFiles(root: string, includeHidden: boolean): Promise<{readonly relativePath: string; readonly byteSize: number}[]> {
  const files: {relativePath: string; byteSize: number}[] = [];
  let byteSize = 0;
  const collect = async (dir: string, prefix: string): Promise<void> => {
    for (const item of (await readdir(dir, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name))) {
      if (item.name.toLowerCase() === '.git') continue;
      if (!includeHidden && (item.name.startsWith('.') || item.name === '__MACOSX')) continue;
      const rel = prefix === '' ? item.name : `${prefix}/${item.name}`;
      const full = path.join(dir, item.name);
      const st = await lstat(full);
      if (st.isSymbolicLink()) throw new ParticipantError('unsafe_path', '源目录不允许符号链接。');
      if (st.isDirectory()) await collect(full, rel);
      else if (st.isFile()) {
        files.push({relativePath: validateRelative(rel), byteSize: st.size});
        byteSize += st.size;
        if (files.length > MAX_IMPORT_FILES || byteSize > MAX_IMPORT_BYTES) {
          throw new ParticipantError('file_too_large', '源目录超过大小或文件数上限。');
        }
      }
    }
  };
  await collect(root, '');
  return files;
}

/** Copies one external file into the workspace through a temporary file,
 * hashing it on the way and stopping at the size limit. */
async function copyExternalFile(source: string, destination: string, maxBytes: number): Promise<{readonly byteSize: number; readonly sha256: string}> {
  const hash = createHash('sha256');
  let total = 0;
  const bounded = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      total += chunk.byteLength;
      if (total > maxBytes) {
        callback(new ParticipantError('file_too_large', '单个文件超过大小上限。'));
        return;
      }
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  const temp = path.join(path.dirname(destination), `.ra-tmp-${randomUUID()}`);
  try {
    await pipeline(createReadStream(source), bounded, createWriteStream(temp, {mode: 0o600, flags: 'wx'}));
    await rename(temp, destination);
  } catch (cause) {
    await unlink(temp).catch(() => undefined);
    if (cause instanceof ParticipantError) throw cause;
    throw new ParticipantError('storage_error', `外部文件复制失败：${cause instanceof Error ? cause.message : String(cause)}`);
  }
  return {byteSize: total, sha256: hash.digest('hex')};
}

/** Removes what a refused import had already written, so it leaves nothing
 * behind for a later import to conflict with. */
async function forgetWritten(written: readonly string[]): Promise<void> {
  await Promise.all(written.map(full => unlink(full).catch(() => undefined)));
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
  if (checkSafeHttpUrl(parsed) === null) return parsed;
  throw new ParticipantError('invalid_input', '元数据请求只允许 HTTPS 或无认证回环 HTTP 地址。');
}

/** The same bounded HTTP participant can be used between SQL transactions. */
export async function getMetadata(payload: JsonValue, signal?: AbortSignal): Promise<JsonValue> {
  const record = requirePayloadObject(payload, '元数据 HTTP 请求无效。');
  const url = validateMetadataUrl(requirePayloadString(record, 'url', '请求地址无效。'));
  const accept = requirePayloadString(record, 'accept', 'Accept 请求头无效。');
  if (accept.length === 0 || accept.length > 256 || !/^[\t\x20-\x7e]+$/u.test(accept))
    throw new ParticipantError('invalid_input', 'Accept 请求头格式无效。');
  const rawMax = record.maxBytes;
  const maxBytes = rawMax === undefined ? 2 * 1024 * 1024
    : typeof rawMax === 'number' && Number.isSafeInteger(rawMax) && rawMax >= 1 && rawMax <= MAX_HTTP_BYTES
      ? rawMax : (() => {throw new ParticipantError('invalid_input', 'HTTP 响应大小上限无效。');})();
  const rawLenient = record.lenientEncoding;
  if (rawLenient !== undefined && typeof rawLenient !== 'boolean') {
    throw new ParticipantError('invalid_input', '字符编码宽松选项无效。');
  }
  const userAgentSuffix = optionalPayloadString(record, 'userAgentSuffix', 'User-Agent 附加信息无效。');
  if (userAgentSuffix !== null && (userAgentSuffix.length === 0 || userAgentSuffix.length > 128 || !/^[\x20-\x7e]+$/u.test(userAgentSuffix))) {
    throw new ParticipantError('invalid_input', 'User-Agent 附加信息格式无效。');
  }
  await using client = MetadataHttp.new();
  const res = await client.get(url, accept, maxBytes, signal, {
    ...(rawLenient === true ? {lenientEncoding: true} : {}),
    ...(userAgentSuffix !== null ? {userAgentSuffix} : {}),
  });
  return 'Ok' in res ? {ok: true, ...res.Ok} : {ok: false, error: res.Err as unknown as JsonValue};
}

/** Generic Core OS reveal (`core.os`), safe metadata HTTP (`core.http`),
 * and external user-path workspace import and export (`core.external-files`,
 * which also publishes files a plugin generated) participants. An import that is refused removes what it had written. */
export function registerCoreIoParticipants(registry: PluginParticipantRegistry): void {
  registry.register('core.os', {
    revealContentObjects: {
      access: 'read',
      async handle(context, payload) {
        requireContentAccess(context);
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
    // The running application's version, for records a plugin writes on its behalf.
    applicationVersion: {
      access: 'read',
      async handle() {return {version: APPLICATION_VERSION};},
    },
  }, {contentAccess: true});

  registry.register('core.http', {
    getMetadata: {
      access: 'read',
      handle(context, payload) {return getMetadata(payload, context.signal);},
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
    exportWorkspaceZip: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '工作区 ZIP 导出请求无效。');
        const subpath = validateRelative(optionalPayloadString(record, 'subpath', '源子路径无效。') ?? '', true);
        const destBase = assertUnmanagedDestination(
          context.store.dataDirectory(),
          requirePayloadString(record, 'destinationPath', '目标导出路径无效。'),
        );
        const renameOnConflict = record.renameOnConflict !== false;
        const rootDirectoryName = optionalPayloadString(record, 'rootDirectoryName', '归档根目录名无效。');
        let archivePrefix = '';
        if (rootDirectoryName !== null) {
          const trimmedRoot = rootDirectoryName.trim();
          if (trimmedRoot !== '') {
            if (trimmedRoot.includes('/') || trimmedRoot.includes('\\') || trimmedRoot.includes('\0') || trimmedRoot === '.' || trimmedRoot === '..') {
              throw new ParticipantError('invalid_input', '归档根目录名无效。');
            }
            archivePrefix = `${trimmedRoot}/`;
          }
        }
        const rawExcludeDirs = record.excludeDirectories;
        if (rawExcludeDirs !== undefined && (!Array.isArray(rawExcludeDirs) || rawExcludeDirs.some(x => typeof x !== 'string'))) {
          throw new ParticipantError('invalid_input', '排除目录列表无效。');
        }
        const rawExcludeExts = record.excludeExtensions;
        if (rawExcludeExts !== undefined && (!Array.isArray(rawExcludeExts) || rawExcludeExts.some(x => typeof x !== 'string'))) {
          throw new ParticipantError('invalid_input', '排除扩展名列表无效。');
        }
        const excludeDirsLower = new Set<string>([
          '.git',
          '.ranote-assets',
          ...((rawExcludeDirs as readonly string[] | undefined) ?? []).map(x => x.toLowerCase()),
        ]);
        const excludeExtsLower = [
          '.ranote',
          ...((rawExcludeExts as readonly string[] | undefined) ?? []).map(x => x.toLowerCase()),
        ];
        const root = await resolveWorkspaceScope(context, record, false);
        const sourceRoot = await assertNoSymlinks(root, subpath);
        const exists = await stat(sourceRoot).then(info => info.isDirectory(), () => false);
        if (!exists) throw new ParticipantError('not_found', '工作区目录不存在。');
        const resolvedSource = await realpath(sourceRoot);
        const entries: ZipSourceEntry[] = [];
        let totalSourceBytes = 0;
        const collect = async (dir: string, prefix: string): Promise<void> => {
          const items = (await readdir(dir, {withFileTypes: true})).sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)));
          for (const item of items) {
            if (item.name.startsWith('.ra-tmp-') || item.name.endsWith('.ra-tmp')) continue;
            const lowerName = item.name.toLowerCase();
            if (lowerName === '.git') continue;
            const rel = prefix === '' ? item.name : `${prefix}/${item.name}`;
            const full = path.join(dir, item.name);
            const info = await lstat(full);
            if (info.isSymbolicLink()) throw new ParticipantError('unsafe_path', '工作区不允许符号链接。');
            if (info.isDirectory()) {
              if (excludeDirsLower.has(lowerName)) continue;
              await collect(full, rel);
            } else if (info.isFile()) {
              const lowerRel = rel.toLowerCase();
              if (excludeExtsLower.some(ext => ext !== '' && lowerRel.endsWith(ext))) continue;
              totalSourceBytes += info.size;
              if (entries.length + 1 > MAX_IMPORT_FILES || totalSourceBytes > MAX_IMPORT_BYTES) {
                throw new ParticipantError('file_too_large', '工作区超过 ZIP 导出大小或文件数上限。');
              }
              entries.push({sourcePath: full, archivePath: `${archivePrefix}${validateRelative(rel)}`});
            }
          }
        };
        await collect(resolvedSource, '');
        const destinationPath = await pickAvailableDestination(destBase, renameOnConflict);
        const written = await writeBoundedZipAtomically(destinationPath, entries);
        return {destinationPath, fileCount: written.fileCount, byteSize: written.byteSize};
      },
    },
    publishGeneratedDirectory: {
      access: 'read',
      handle: (context, payload) => publishGeneratedDirectory(context.store.dataDirectory(), payload, context.signal),
    },
    inspectPath: {
      access: 'read',
      async handle(_context, payload) {
        const record = requirePayloadObject(payload, '外部路径检查请求无效。');
        const sourcePath = requirePayloadString(record, 'sourcePath', '源路径无效。').trim();
        const includeHidden = payloadFlag(record, 'includeHidden');
        const textMatch = parseInspectTextMatch(record.textMatch);
        if (!path.isAbsolute(sourcePath) || sourcePath.includes('\0')) {
          throw new ParticipantError('invalid_input', '源路径必须是绝对路径。');
        }
        const info = await lstat(sourcePath).catch(() => undefined);
        if (info === undefined) throw new ParticipantError('not_found', '找不到源路径。');
        if (info.isSymbolicLink()) throw new ParticipantError('unsafe_path', '不允许读取符号链接路径。');
        if (info.isFile()) {
          if (record.archives === false) {
            const name = path.basename(sourcePath);
            let matchedFiles: string[] | undefined;
            if (textMatch !== null) {
              matchedFiles = matchesExtension(name, textMatch.extensions) && await fileContainsText(sourcePath, info.size, textMatch)
                ? [name] : [];
            }
            return {
              kind: 'file', fileCount: 1, byteSize: info.size, name, files: [name],
              ...(matchedFiles === undefined ? {} : {matchedFiles}),
            };
          }
          if (info.size > MAX_ARCHIVE_BYTES) throw new ParticipantError('file_too_large', '归档文件超过大小限制。');
          const entries = readBoundedZip(await readFile(sourcePath));
          const byteSize = entries.reduce((sum, e) => sum + e.bytes.byteLength, 0);
          const matchedFiles = textMatch === null ? undefined
            : entries
              .filter(e => matchesExtension(e.relativePath, textMatch.extensions) && bytesContainText(e.bytes, textMatch))
              .map(e => e.relativePath);
          return {
            kind: 'zip', fileCount: entries.length, byteSize, files: entries.map(e => e.relativePath),
            ...(matchedFiles === undefined ? {} : {matchedFiles}),
          };
        }
        if (!info.isDirectory()) throw new ParticipantError('invalid_input', '源路径既不是目录也不是归档文件。');
        const resolved = await realpath(sourcePath);
        const files = await listExternalFiles(resolved, includeHidden);
        let matchedFiles: string[] | undefined;
        if (textMatch !== null) {
          matchedFiles = [];
          for (const file of files) {
            if (!matchesExtension(file.relativePath, textMatch.extensions)) continue;
            if (await fileContainsText(path.join(resolved, file.relativePath), file.byteSize, textMatch)) {
              matchedFiles.push(file.relativePath);
            }
          }
        }
        return {
          kind: 'directory', fileCount: files.length, byteSize: files.reduce((sum, file) => sum + file.byteSize, 0),
          files: files.map(file => file.relativePath),
          ...(matchedFiles === undefined ? {} : {matchedFiles}),
        };
      },
    },
    importPathToWorkspace: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '外部目录导入请求无效。');
        const sourcePath = requirePayloadString(record, 'sourcePath', '源路径无效。').trim();
        const subpath = validateRelative(optionalPayloadString(record, 'subpath', '目标子路径无效。') ?? '', true);
        const includeHidden = payloadFlag(record, 'includeHidden');
        if (!path.isAbsolute(sourcePath) || sourcePath.includes('\0')) {
          throw new ParticipantError('invalid_input', '源路径必须是绝对路径。');
        }
        const info = await lstat(sourcePath).catch(() => undefined);
        if (info === undefined) throw new ParticipantError('not_found', '找不到源路径。');
        if (info.isSymbolicLink()) throw new ParticipantError('unsafe_path', '不允许导入符号链接路径。');
        const scopeRoot = await resolveWorkspaceScope(context, record, true);
        const targetBase = await assertNoSymlinks(scopeRoot, subpath);
        await mkdir(targetBase, {recursive: true});
        const imported: JsonValue[] = [];
        const written: string[] = [];
        try {
          if (info.isFile()) {
            if (info.size > MAX_ARCHIVE_BYTES) throw new ParticipantError('file_too_large', '归档文件超过大小限制。');
            for (const entry of readBoundedZip(await readFile(sourcePath))) {
              const full = await assertNoSymlinks(targetBase, entry.relativePath);
              await mkdir(path.dirname(full), {recursive: true});
              const temp = path.join(path.dirname(full), `.ra-tmp-${randomUUID()}`);
              try {await writeFile(temp, entry.bytes, {mode: 0o600}); await rename(temp, full);}
              catch (cause) {await unlink(temp).catch(() => undefined); throw cause;}
              written.push(full);
              imported.push({relativePath: entry.relativePath, byteSize: entry.bytes.byteLength, sha256: createHash('sha256').update(entry.bytes).digest('hex')});
            }
          } else {
            if (!info.isDirectory()) throw new ParticipantError('invalid_input', '源路径既不是目录也不是归档文件。');
            const resolved = await realpath(sourcePath);
            for (const file of await listExternalFiles(resolved, includeHidden)) {
              const full = await assertNoSymlinks(targetBase, file.relativePath);
              await mkdir(path.dirname(full), {recursive: true});
              const source = path.join(resolved, file.relativePath);
              const st = await lstat(source);
              if (st.isSymbolicLink() || !st.isFile()) throw new ParticipantError('unsafe_path', '源目录不允许符号链接。');
              const copied = await copyExternalFile(source, full, MAX_IMPORT_BYTES);
              written.push(full);
              imported.push({relativePath: file.relativePath, ...copied});
            }
          }
        } catch (cause) {
          await forgetWritten(written);
          throw cause;
        }
        return {files: imported};
      },
    },
    importFilesToWorkspace: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '外部文件导入请求无效。');
        const rawSources = record.sourcePaths;
        if (!Array.isArray(rawSources) || rawSources.length === 0 || rawSources.length > 500 || rawSources.some(s => typeof s !== 'string')) {
          throw new ParticipantError('invalid_input', '待导入文件列表无效。');
        }
        const subpath = validateRelative(optionalPayloadString(record, 'subpath', '目标子路径无效。') ?? '', true);
        const destDir = validateRelative(optionalPayloadString(record, 'destinationDirectory', '目标目录无效。') ?? '', true);
        if (
          (subpath !== '' && subpath.split('/').some(seg => seg.toLowerCase() === '.git'))
          || (destDir !== '' && destDir.split('/').some(seg => seg.toLowerCase() === '.git'))
        ) {
          throw new ParticipantError('unsafe_path', '不允许导入到 .git 路径。');
        }
        const rawMax = record.maxFileBytes;
        const maxFileBytes = rawMax === undefined ? MAX_SINGLE_FILE_BYTES
          : typeof rawMax === 'number' && Number.isSafeInteger(rawMax) && rawMax >= 1 && rawMax <= MAX_IMPORT_BYTES
            ? rawMax : (() => {throw new ParticipantError('invalid_input', '单个文件大小上限无效。');})();
        const rawTotal = record.maxTotalBytes;
        const maxTotalBytes = rawTotal === undefined ? null
          : typeof rawTotal === 'number' && Number.isSafeInteger(rawTotal) && rawTotal >= 1 && rawTotal <= MAX_IMPORT_BYTES
            ? rawTotal : (() => {throw new ParticipantError('invalid_input', '导入文件总大小上限无效。');})();
        const scopeRoot = await resolveWorkspaceScope(context, record, true);
        const targetBase = await assertNoSymlinks(scopeRoot, subpath);
        await mkdir(targetBase, {recursive: true});
        const imported: JsonValue[] = [];
        const written: string[] = [];
        let total = 0;
        try {
          for (const rawPath of rawSources as string[]) {
            const src = rawPath.trim();
            if (!path.isAbsolute(src) || src.includes('\0')) throw new ParticipantError('invalid_input', '源文件路径必须是绝对路径。');
            const st = await lstat(src).catch(() => undefined);
            if (st === undefined) throw new ParticipantError('not_found', '找不到待导入文件。');
            if (st.isSymbolicLink()) throw new ParticipantError('unsafe_path', '不允许导入符号链接文件。');
            if (!st.isFile()) throw new ParticipantError('invalid_input', '只能导入普通文件。');
            if (st.size > maxFileBytes) throw new ParticipantError('file_too_large', '单个文件超过大小上限。');
            total += st.size;
            if (maxTotalBytes !== null && total > maxTotalBytes) throw new ParticipantError('file_too_large', '待导入文件总大小超过上限。');
            const name = path.basename(src);
            const rel = validateRelative(destDir === '' ? name : `${destDir}/${name}`);
            if (rel.split('/').some(seg => seg.toLowerCase() === '.git')) {
              throw new ParticipantError('unsafe_path', '不允许导入 .git 路径。');
            }
            const full = await assertNoSymlinks(targetBase, rel);
            if (await lstat(full).then(() => true, () => false)) throw new ParticipantError('file_conflict', `目标工作区文件已存在：${rel}`);
            await mkdir(path.dirname(full), {recursive: true});
            const copied = await copyExternalFile(src, full, maxFileBytes);
            written.push(full);
            imported.push({sourcePath: src, relativePath: rel, ...copied});
          }
        } catch (cause) {
          await forgetWritten(written);
          throw cause;
        }
        return {files: imported};
      },
    },
  });

  registry.register('core.plugin-operations', {
    probeRead: {
      access: 'read',
      async handle(context, payload) {
        if (context.probePluginRead === undefined) {
          throw new ParticipantError('capability_unavailable', '跨插件只读调用未就绪。');
        }
        const record = requirePayloadObject(payload, '跨插件只读探测请求无效。');
        const capability = requirePayloadString(record, 'capability', '目标能力名称无效。').trim();
        const operation = requirePayloadString(record, 'operation', '目标操作名称无效。').trim();
        const valueFormat = record.valueFormat;
        if (valueFormat !== undefined && valueFormat !== 'exact-json') throw new ParticipantError('invalid_input', '跨插件请求编码无效。');
        if (capability.length === 0 || operation.length === 0) {
          throw new ParticipantError('invalid_input', '目标能力或操作不能为空。');
        }
        return {available: await context.probePluginRead(capability, operation, valueFormat)};
      },
    },
    invokeRead: {
      access: 'read',
      async handle(context, payload) {
        if (context.invokePluginRead === undefined) {
          throw new ParticipantError('capability_unavailable', '跨插件只读调用未就绪。');
        }
        const record = requirePayloadObject(payload, '跨插件只读调用请求无效。');
        const capability = requirePayloadString(record, 'capability', '目标能力名称无效。').trim();
        const operation = requirePayloadString(record, 'operation', '目标操作名称无效。').trim();
        const valueFormat = record.valueFormat;
        if (valueFormat !== undefined && valueFormat !== 'exact-json') throw new ParticipantError('invalid_input', '跨插件请求编码无效。');
        const nestedPayload = record.payload ?? {};
        if (capability.length === 0 || operation.length === 0) {
          throw new ParticipantError('invalid_input', '目标能力或操作不能为空。');
        }
        return context.invokePluginRead(capability, operation, nestedPayload, valueFormat);
      },
    },
  }, {contentAccess: true});
}
