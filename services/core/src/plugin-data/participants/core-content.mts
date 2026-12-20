import {createHash, randomUUID} from 'node:crypto';
import {lstat, mkdir, readFile, realpath, rename, stat, unlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {StoredObjectRead, StoredObjectReadError} from '../../content/stored-read.mts';
import {checkSafeHttpUrl, MetadataHttp} from '../../runtime-plugins/metadata-http.mts';
import {
  CORE_BINARY_RESULT_TOKEN_KEY,
  ParticipantError,
  optionalPayloadString,
  requirePayloadObject,
  requirePayloadString,
  type ParticipantContext,
  type PluginParticipantRegistry,
} from './index.mts';
import {assertUnmanagedDestination, pickAvailableDestination, writeExternalAtomically} from './core-destination.mts';
import {assertNoSymlinks, resolveWorkspaceScope, validateRelative} from './core-workspace.mts';
import {countDocumentPages, projectPageRange, projectStrippedFullDocument, stripInlineImageUris} from '../../docling/projection.mts';

const SHA256_RE = /^[0-9a-f]{64}$/u;
const MAX_INLINE_OBJECT_BYTES = 12 * 1024 * 1024;
const MAX_URL_IMPORT_BYTES = 128 * 1024 * 1024;
const MAX_WORKSPACE_IMPORT_BYTES = 256 * 1024 * 1024;
const MAX_HBS_TEXT_BYTES = 8 * 1024 * 1024;
const HBS_PLUGIN_KIND_RE = /^[a-z][a-z0-9_-]{0,63}$/u;
const PDF_MAGIC_BYTES = Buffer.from('%PDF-', 'ascii');

function sanitizeImportedFileName(raw: string): string | null {
  const cleaned = raw.replace(/[\x00-\x1f\x7f]/gu, '').replace(/[\\/]+/gu, '_').trim();
  if (cleaned.length === 0 || cleaned === '.' || cleaned === '..') return null;
  return cleaned.length > 200 ? cleaned.slice(0, 200) : cleaned;
}

function deriveImportedFileName(fileNameHint: string | null, finalUrl: string, mimeType: string): string {
  if (fileNameHint !== null) {
    const hinted = sanitizeImportedFileName(fileNameHint);
    if (hinted !== null) return hinted;
  }
  const isPdf = mimeType.toLowerCase() === 'application/pdf';
  try {
    const parsed = new URL(finalUrl);
    const segments = parsed.pathname.split('/').filter(seg => seg.length > 0);
    const last = segments.at(-1);
    if (last !== undefined) {
      let decoded = last;
      try {decoded = decodeURIComponent(last);} catch {decoded = last;}
      const candidate = sanitizeImportedFileName(decoded);
      if (candidate !== null) {
        if (isPdf && !candidate.toLowerCase().endsWith('.pdf')) return `${candidate}.pdf`;
        return candidate;
      }
    }
  } catch {
    // Fall back to default generic filename below.
  }
  return isPdf ? 'download.pdf' : 'download';
}

async function persistContentObject(
  context: ParticipantContext,
  bytes: Uint8Array,
  mimeType: string,
  checkCapacity: boolean,
): Promise<{readonly sha256: string; readonly mimeType: string; readonly byteSize: number}> {
  if (checkCapacity) {
    try {
      await context.store.ensureContentImportCapacity(BigInt(bytes.byteLength));
    } catch (cause) {
      throw new ParticipantError('storage_error', `存储容量校验失败：${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const relativePath = `${sha256.slice(0, 2)}/${sha256}`;
  const target = path.join(context.store.contentDirectory(), relativePath);
  await mkdir(path.dirname(target), {recursive: true});
  if (!await stat(target).then(entry => entry.isFile(), () => false)) {
    const temp = `${target}.tmp-${randomUUID()}`;
    try {
      await writeFile(temp, bytes, {mode: 0o600});
      await rename(temp, target);
    } catch (cause) {
      await unlink(temp).catch(() => undefined);
      throw new ParticipantError('storage_error', `内容对象落盘失败：${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
  await context.db.run(
    "insert or ignore into content_objects (sha256, relative_path, mime_type, byte_size, created_at) values (?1, ?2, ?3, ?4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
    [sha256, relativePath, mimeType, bytes.byteLength],
  );
  await context.db.run('delete from content_object_gc_candidates where content_sha256 = ?1', [sha256]);
  return {sha256, mimeType, byteSize: bytes.byteLength};
}

function requirePluginHbsKind(record: {readonly [key: string]: unknown}): string {
  const kind = requirePayloadString(record as never, 'kind', 'HBS 文档种类无效。').trim();
  if (!HBS_PLUGIN_KIND_RE.test(kind) || kind === 'note' || kind === 'text') {
    throw new ParticipantError('invalid_input', '插件 HBS 文档种类不受支持。');
  }
  return kind;
}

interface StagedPayloadEntry {
  readonly packageKey: string;
  readonly bytes: Buffer;
}

const STAGED_PAYLOADS = new Map<string, StagedPayloadEntry>();

/** Registers an in-memory binary payload bound to a single package key so a
 * backend operation can commit it into Core's content store without crossing
 * the 16 MiB JSON frame limit or exposing host filesystem paths. */
export function registerStagedPayload(
  packageKey: string,
  bytes: Buffer,
): {readonly token: string; readonly release: () => void} {
  const token = randomUUID();
  STAGED_PAYLOADS.set(token, {packageKey, bytes});
  let released = false;
  return {
    token,
    release() {
      if (released) return;
      released = true;
      STAGED_PAYLOADS.delete(token);
    },
  };
}

/** Core content-addressed object store (`core.content-objects`) and HBS text
 * document synchronization (`core.hbs`) participants. */
export function registerCoreContentParticipants(registry: PluginParticipantRegistry): void {
  registry.register('core.content-objects', {
    stat: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '内容对象查询请求无效。');
        const sha256 = requirePayloadString(record, 'sha256', '内容摘要无效。');
        if (!SHA256_RE.test(sha256)) throw new ParticipantError('invalid_input', '内容摘要格式无效。');
        const row = await context.db.get<Record<string, unknown>>(
          'select sha256, mime_type, byte_size, created_at from content_objects where sha256 = ?1',
          sha256,
        );
        if (row === undefined) return null;
        return {
          sha256: String(row.sha256),
          mimeType: String(row.mime_type),
          byteSize: Number(row.byte_size),
          createdAt: String(row.created_at),
        };
      },
    },
    readBytes: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '内容对象读取请求无效。');
        const sha256 = requirePayloadString(record, 'sha256', '内容摘要无效。');
        if (!SHA256_RE.test(sha256)) throw new ParticipantError('invalid_input', '内容摘要格式无效。');
        const row = await context.db.get<{relative_path: string; mime_type: string; byte_size: number | bigint}>(
          'select relative_path, mime_type, byte_size from content_objects where sha256 = ?1',
          sha256,
        );
        if (row === undefined) throw new ParticipantError('not_found', '内容对象不存在。');
        if (Number(row.byte_size) > MAX_INLINE_OBJECT_BYTES) {
          throw new ParticipantError('file_too_large', '内容对象超过单帧读取上限。');
        }
        try {
          const reader = await StoredObjectRead.resolve(context.store.contentDirectory(), String(row.relative_path));
          const bytes = await reader.read();
          if (bytes.byteLength > MAX_INLINE_OBJECT_BYTES) {
            throw new ParticipantError('file_too_large', '内容对象超过单帧读取上限。');
          }
          return {
            sha256,
            mimeType: String(row.mime_type),
            byteSize: bytes.byteLength,
            bytesBase64: bytes.toString('base64'),
          };
        } catch (cause) {
          if (cause instanceof ParticipantError) throw cause;
          if (cause instanceof StoredObjectReadError && cause.kind === 'missing_file') {
            throw new ParticipantError('not_found', '内容对象文件已不存在。');
          }
          throw new ParticipantError('storage_error', '内容对象读取失败。');
        }
      },
    },
    openBinaryResult: {
      access: 'read',
      async handle(context, payload) {
        if (context.stageBinaryResult === undefined) {
          throw new ParticipantError('invalid_input', '当前操作不支持二进制直传返回。');
        }
        const record = requirePayloadObject(payload, '内容对象读取请求无效。');
        const sha256 = requirePayloadString(record, 'sha256', '内容摘要无效。');
        if (!SHA256_RE.test(sha256)) throw new ParticipantError('invalid_input', '内容摘要格式无效。');
        const rawMax = record.maxBytes;
        const maxBytes = rawMax === undefined ? MAX_WORKSPACE_IMPORT_BYTES
          : typeof rawMax === 'number' && Number.isSafeInteger(rawMax) && rawMax > 0 && rawMax <= MAX_WORKSPACE_IMPORT_BYTES
            ? rawMax : (() => {throw new ParticipantError('invalid_input', '读取大小上限无效。');})();
        const requirePrefixBase64 = optionalPayloadString(record, 'requirePrefixBase64', '魔数前缀无效。');
        const row = await context.db.get<{relative_path: string; mime_type: string; byte_size: number | bigint}>(
          'select relative_path, mime_type, byte_size from content_objects where sha256 = ?1',
          sha256,
        );
        if (row === undefined) throw new ParticipantError('not_found', '内容对象不存在。');
        if (Number(row.byte_size) > maxBytes) {
          throw new ParticipantError('file_too_large', '内容对象超过读取大小上限。');
        }
        let reader: StoredObjectRead;
        try {
          reader = await StoredObjectRead.resolve(context.store.contentDirectory(), String(row.relative_path));
          if (requirePrefixBase64 !== null) {
            const prefix = Buffer.from(requirePrefixBase64, 'base64');
            const actual = await reader.readPrefix(prefix.byteLength);
            if (!actual.equals(prefix)) {
              throw new ParticipantError('invalid_file_format', '内容对象格式头与要求不匹配。');
            }
          }
        } catch (cause) {
          if (cause instanceof ParticipantError) throw cause;
          if (cause instanceof StoredObjectReadError && cause.kind === 'missing_file') {
            throw new ParticipantError('not_found', '内容对象文件已不存在。');
          }
          throw new ParticipantError('storage_error', '内容对象读取失败。');
        }
        const token = context.stageBinaryResult(async () => {
          try {
            const bytes = await reader.read();
            if (bytes.byteLength > maxBytes) {
              throw new ParticipantError('file_too_large', '内容对象超过读取大小上限。');
            }
            return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          } catch (cause) {
            if (cause instanceof ParticipantError) throw cause;
            if (cause instanceof StoredObjectReadError && cause.kind === 'missing_file') {
              throw new ParticipantError('not_found', '内容对象文件已不存在。');
            }
            throw new ParticipantError('storage_error', '内容对象读取失败。');
          }
        });
        return {
          [CORE_BINARY_RESULT_TOKEN_KEY]: token,
          sha256,
          mimeType: String(row.mime_type),
          byteSize: Number(row.byte_size),
        };
      },
    },
    putBytes: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '内容对象写入请求无效。');
        const bytesBase64 = requirePayloadString(record, 'bytesBase64', '内容字节无效。');
        const mimeType = requirePayloadString(record, 'mimeType', '媒体类型无效。').trim();
        if (mimeType.length === 0 || mimeType.length > 128) {
          throw new ParticipantError('invalid_input', '媒体类型无效。');
        }
        const bytes = Buffer.from(bytesBase64, 'base64');
        if (bytes.byteLength > MAX_INLINE_OBJECT_BYTES) {
          throw new ParticipantError('file_too_large', '内容对象超过单帧写入上限。');
        }
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const relativePath = `${sha256.slice(0, 2)}/${sha256}`;
        const contentDir = context.store.contentDirectory();
        const target = path.join(contentDir, relativePath);
        await mkdir(path.dirname(target), {recursive: true});
        const exists = await stat(target).then(info => info.isFile(), () => false);
        if (!exists) {
          const temp = `${target}.tmp-${randomUUID()}`;
          try {
            await writeFile(temp, bytes, {mode: 0o600});
            await rename(temp, target);
          } catch (cause) {
            await unlink(temp).catch(() => undefined);
            throw new ParticipantError('storage_error', `内容对象落盘失败：${cause instanceof Error ? cause.message : String(cause)}`);
          }
        }
        await context.db.run(
          "insert or ignore into content_objects (sha256, relative_path, mime_type, byte_size, created_at) values (?1, ?2, ?3, ?4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
          [sha256, relativePath, mimeType, bytes.byteLength],
        );
        await context.db.run('delete from content_object_gc_candidates where content_sha256 = ?1', [sha256]);
        return {sha256, mimeType, byteSize: bytes.byteLength};
      },
    },
    commitStagedPayload: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '暂存内容提交请求无效。');
        const stagingToken = requirePayloadString(record, 'stagingToken', '暂存令牌无效。').trim();
        const mimeType = requirePayloadString(record, 'mimeType', '媒体类型无效。').trim();
        if (stagingToken.length === 0 || mimeType.length === 0 || mimeType.length > 128) {
          throw new ParticipantError('invalid_input', '暂存提交参数无效。');
        }
        const entry = STAGED_PAYLOADS.get(stagingToken);
        if (entry === undefined || entry.packageKey !== context.packageKey) {
          throw new ParticipantError('not_found', '找不到对应的暂存内容载荷。');
        }
        const bytes = entry.bytes;
        try {
          await context.store.ensureContentImportCapacity(BigInt(bytes.byteLength));
        } catch (cause) {
          throw new ParticipantError('storage_error', `存储容量校验失败：${cause instanceof Error ? cause.message : String(cause)}`);
        }
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const relativePath = `${sha256.slice(0, 2)}/${sha256}`;
        const target = path.join(context.store.contentDirectory(), relativePath);
        await mkdir(path.dirname(target), {recursive: true});
        const exists = await stat(target).then(info => info.isFile(), () => false);
        if (!exists) {
          const temp = `${target}.tmp-${randomUUID()}`;
          try {
            await writeFile(temp, bytes, {mode: 0o600});
            await rename(temp, target);
          } catch (cause) {
            await unlink(temp).catch(() => undefined);
            throw new ParticipantError('storage_error', `内容对象落盘失败：${cause instanceof Error ? cause.message : String(cause)}`);
          }
        }
        await context.db.run(
          "insert or ignore into content_objects (sha256, relative_path, mime_type, byte_size, created_at) values (?1, ?2, ?3, ?4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
          [sha256, relativePath, mimeType, bytes.byteLength],
        );
        await context.db.run('delete from content_object_gc_candidates where content_sha256 = ?1', [sha256]);
        return {sha256, mimeType, byteSize: bytes.byteLength};
      },
    },
    importFromWorkspace: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '工作区对象导入请求无效。');
        const relativePath = validateRelative(requirePayloadString(record, 'relativePath', '工作区文件路径无效。'));
        const mimeType = requirePayloadString(record, 'mimeType', '媒体类型无效。').trim();
        if (mimeType.length === 0 || mimeType.length > 128) {
          throw new ParticipantError('invalid_input', '媒体类型无效。');
        }
        const rawMax = record.maxBytes;
        const maxBytes = rawMax === undefined ? MAX_WORKSPACE_IMPORT_BYTES
          : typeof rawMax === 'number' && Number.isSafeInteger(rawMax) && rawMax > 0 && rawMax <= MAX_WORKSPACE_IMPORT_BYTES
            ? rawMax : (() => {throw new ParticipantError('invalid_input', '导入大小上限无效。');})();
        const root = await resolveWorkspaceScope(context, record, false);
        const full = await assertNoSymlinks(root, relativePath);
        const info = await stat(full).catch(() => undefined);
        if (info === undefined || !info.isFile()) throw new ParticipantError('not_found', '工作区文件不存在。');
        if (info.size > maxBytes) throw new ParticipantError('file_too_large', '工作区文件超过大小限制。');
        const bytes = await readFile(full);
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const objectRelativePath = `${sha256.slice(0, 2)}/${sha256}`;
        const target = path.join(context.store.contentDirectory(), objectRelativePath);
        await mkdir(path.dirname(target), {recursive: true});
        const exists = await stat(target).then(entry => entry.isFile(), () => false);
        if (!exists) {
          const temp = `${target}.tmp-${randomUUID()}`;
          try {
            await writeFile(temp, bytes, {mode: 0o600});
            await rename(temp, target);
          } catch (cause) {
            await unlink(temp).catch(() => undefined);
            throw new ParticipantError('storage_error', `内容对象落盘失败：${cause instanceof Error ? cause.message : String(cause)}`);
          }
        }
        await context.db.run(
          "insert or ignore into content_objects (sha256, relative_path, mime_type, byte_size, created_at) values (?1, ?2, ?3, ?4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
          [sha256, objectRelativePath, mimeType, bytes.byteLength],
        );
        await context.db.run('delete from content_object_gc_candidates where content_sha256 = ?1', [sha256]);
        return {sha256, mimeType, byteSize: bytes.byteLength};
      },
    },
    importExternalFile: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '外部文件导入请求无效。');
        const sourcePath = requirePayloadString(record, 'sourcePath', '源文件路径无效。').trim();
        if (!path.isAbsolute(sourcePath) || sourcePath.includes('\0')) {
          throw new ParticipantError('invalid_input', '源文件路径必须是绝对路径。');
        }
        const mimeType = requirePayloadString(record, 'mimeType', '媒体类型无效。').trim();
        if (mimeType.length === 0 || mimeType.length > 128) {
          throw new ParticipantError('invalid_input', '媒体类型无效。');
        }
        const rawMax = record.maxBytes;
        const maxBytes = rawMax === undefined ? MAX_URL_IMPORT_BYTES
          : typeof rawMax === 'number' && Number.isSafeInteger(rawMax) && rawMax > 0 && rawMax <= MAX_WORKSPACE_IMPORT_BYTES
            ? rawMax : (() => {throw new ParticipantError('invalid_input', '文件大小上限无效。');})();
        const requirePrefixBase64 = optionalPayloadString(record, 'requirePrefixBase64', '魔数前缀无效。');
        let resolvedPath: string;
        try {
          resolvedPath = await realpath(sourcePath);
        } catch (cause) {
          const errCode = (cause as NodeJS.ErrnoException | undefined)?.code;
          if (errCode === 'ENOENT' || errCode === 'ENOTDIR') {
            throw new ParticipantError('not_found', '找不到源文件。');
          }
          if (errCode === 'ELOOP') {
            throw new ParticipantError('unsafe_path', '符号链接存在循环引用。');
          }
          throw new ParticipantError('storage_error', `无法解析源文件路径：${cause instanceof Error ? cause.message : String(cause)}`);
        }
        const info = await lstat(resolvedPath).catch(() => undefined);
        if (info === undefined) throw new ParticipantError('not_found', '找不到源文件。');
        if (!info.isFile()) throw new ParticipantError('invalid_input', '源路径不是普通文件。');
        if (info.size > maxBytes) throw new ParticipantError('file_too_large', '源文件超过大小限制。');
        const bytes = await readFile(resolvedPath);
        if (bytes.byteLength > maxBytes) throw new ParticipantError('file_too_large', '源文件超过大小限制。');
        if (requirePrefixBase64 !== null) {
          const prefix = Buffer.from(requirePrefixBase64, 'base64');
          if (!bytes.subarray(0, prefix.byteLength).equals(prefix)) {
            throw new ParticipantError('invalid_file_format', '源文件格式头与要求不匹配。');
          }
        }
        const stored = await persistContentObject(context, bytes, mimeType, true);
        return {...stored, fileName: path.basename(sourcePath)};
      },
    },
    importFromUrl: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '远程内容导入请求无效。');
        const rawUrl = requirePayloadString(record, 'url', '请求地址无效。').trim();
        let parsedUrl: URL;
        try {parsedUrl = new URL(rawUrl);} catch {throw new ParticipantError('invalid_input', '远程内容请求地址无效。');}
        if (parsedUrl.username !== '' || parsedUrl.password !== '') {
          throw new ParticipantError('invalid_input', '远程内容请求地址不允许携带凭据。');
        }
        if (checkSafeHttpUrl(parsedUrl) !== null) {
          throw new ParticipantError('invalid_input', '远程内容请求只允许 HTTPS 或无认证回环 HTTP 地址。');
        }
        const mimeType = requirePayloadString(record, 'mimeType', '媒体类型无效。').trim();
        if (mimeType.length === 0 || mimeType.length > 128 || !/^[\x21-\x7e]+$/u.test(mimeType)) {
          throw new ParticipantError('invalid_input', '媒体类型无效。');
        }
        const rawMax = record.maxBytes;
        const maxBytes = rawMax === undefined ? MAX_URL_IMPORT_BYTES
          : typeof rawMax === 'number' && Number.isSafeInteger(rawMax) && rawMax >= 1 && rawMax <= MAX_URL_IMPORT_BYTES
            ? rawMax : (() => {throw new ParticipantError('invalid_input', '远程内容大小上限无效。');})();
        const rawAccept = optionalPayloadString(record, 'accept', 'Accept 请求头无效。');
        const isPdfTarget = mimeType.toLowerCase() === 'application/pdf';
        const accept = rawAccept ?? (isPdfTarget ? 'application/pdf, application/octet-stream;q=0.9, */*;q=0.1' : `${mimeType}, */*;q=0.1`);
        if (accept.length === 0 || accept.length > 256 || !/^[\t\x20-\x7e]+$/u.test(accept)) {
          throw new ParticipantError('invalid_input', 'Accept 请求头格式无效。');
        }
        const requirePrefixBase64 = optionalPayloadString(record, 'requirePrefixBase64', '魔数前缀无效。');
        const fileNameHint = optionalPayloadString(record, 'fileNameHint', '文件名提示无效。');
        const userAgentSuffix = optionalPayloadString(record, 'userAgentSuffix', 'User-Agent 附加信息无效。');
        if (userAgentSuffix !== null && (userAgentSuffix.length === 0 || userAgentSuffix.length > 128 || !/^[\x20-\x7e]+$/u.test(userAgentSuffix))) {
          throw new ParticipantError('invalid_input', 'User-Agent 附加信息格式无效。');
        }

        await using client = MetadataHttp.new();
        const downloaded = await client.getBinary(parsedUrl, accept, maxBytes, context.signal, {
          ...(userAgentSuffix !== null ? {userAgentSuffix} : {}),
        });
        if ('Err' in downloaded) {
          return {ok: false, error: downloaded.Err as unknown as JsonValue};
        }

        const bytes = Buffer.from(downloaded.Ok.bytes.buffer, downloaded.Ok.bytes.byteOffset, downloaded.Ok.bytes.byteLength);
        const responseMediaType = downloaded.Ok.contentType.split(';')[0]?.trim().toLowerCase() ?? '';
        if (isPdfTarget && (responseMediaType === 'text/html' || responseMediaType === 'application/xhtml+xml')) {
          return {
            ok: false,
            error: {
              kind: 'invalidFileFormat',
              cause: '远程响应为 HTML 页面，非目标 PDF 文件。',
              contentType: downloaded.Ok.contentType,
            },
          };
        }
        if (requirePrefixBase64 !== null) {
          const prefix = Buffer.from(requirePrefixBase64, 'base64');
          if (!bytes.subarray(0, prefix.byteLength).equals(prefix)) {
            return {
              ok: false,
              error: {
                kind: 'invalidFileFormat',
                cause: '远程文件内容头与要求不匹配。',
                contentType: downloaded.Ok.contentType,
              },
            };
          }
        }
        if (isPdfTarget && !bytes.subarray(0, PDF_MAGIC_BYTES.byteLength).equals(PDF_MAGIC_BYTES)) {
          return {
            ok: false,
            error: {
              kind: 'invalidFileFormat',
              cause: '远程响应缺少 PDF 文件头标记。',
              contentType: downloaded.Ok.contentType,
            },
          };
        }

        const stored = await persistContentObject(context, bytes, mimeType, true);
        const fileName = deriveImportedFileName(fileNameHint, downloaded.Ok.finalUrl, mimeType);
        return {
          ok: true,
          sha256: stored.sha256,
          byteSize: stored.byteSize,
          mimeType: stored.mimeType,
          fileName,
          finalUrl: downloaded.Ok.finalUrl,
        };
      },
    },
    exportExternalFile: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '内容对象导出请求无效。');
        const sha256 = requirePayloadString(record, 'sha256', '内容摘要无效。');
        if (!SHA256_RE.test(sha256)) throw new ParticipantError('invalid_input', '内容摘要格式无效。');
        const destBase = assertUnmanagedDestination(
          context.store.dataDirectory(),
          requirePayloadString(record, 'destinationPath', '目标导出路径无效。'),
        );
        const renameOnConflict = record.renameOnConflict !== false;
        const row = await context.db.get<{relative_path: string}>(
          'select relative_path from content_objects where sha256 = ?1',
          sha256,
        );
        if (row === undefined) throw new ParticipantError('not_found', '内容对象不存在。');
        let bytes: Uint8Array;
        try {
          const reader = await StoredObjectRead.resolve(context.store.contentDirectory(), String(row.relative_path));
          bytes = await reader.read();
        } catch (cause) {
          if (cause instanceof StoredObjectReadError && cause.kind === 'missing_file') {
            throw new ParticipantError('not_found', '内容对象文件已不存在。');
          }
          throw new ParticipantError('storage_error', '内容对象读取失败。');
        }
        const destinationPath = await pickAvailableDestination(destBase, renameOnConflict);
        await writeExternalAtomically(destinationPath, bytes);
        return {destinationPath, fileCount: 1, byteSize: bytes.byteLength};
      },
    },
    markGcCandidate: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '内容回收标记请求无效。');
        const sha256 = requirePayloadString(record, 'sha256', '内容摘要无效。');
        if (!SHA256_RE.test(sha256)) throw new ParticipantError('invalid_input', '内容摘要格式无效。');
        const reason = optionalPayloadString(record, 'reason', '回收原因无效。') ?? 'live_reference_removed';
        if (!['never_attached', 'live_reference_removed', 'revision_pruned', 'reconciliation'].includes(reason)) {
          throw new ParticipantError('invalid_input', '不支持的内容回收原因。');
        }
        await context.db.run(
          "insert or ignore into content_object_gc_candidates (content_sha256, unreferenced_since, not_before, reason) values (?1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+14 days'), ?2)",
          [sha256, reason],
        );
        return {marked: true};
      },
    },
  });

  registry.register('core.hbs', {
    readDocument: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, 'HBS 文档读取请求无效。');
        const documentId = requirePayloadString(record, 'documentId', '文档标识无效。').trim();
        if (documentId.length === 0) throw new ParticipantError('invalid_input', '文档标识不能为空。');
        const row = await context.db.get<{id: string; revision: number | bigint; content: string; baseline: string}>(
          'select id, revision, content, baseline from hbs_text_documents where id = ?1',
          documentId,
        );
        if (row === undefined) return null;
        return {
          documentId: String(row.id),
          revision: Number(row.revision),
          content: String(row.content),
          baseline: String(row.baseline),
          contentSha256: createHash('sha256').update(String(row.content), 'utf8').digest('hex'),
        };
      },
    },
    commitText: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, 'HBS 文本提交请求无效。');
        const documentId = requirePayloadString(record, 'documentId', '文档标识无效。').trim();
        const content = requirePayloadString(record, 'content', '文档内容无效。');
        const baseline = optionalPayloadString(record, 'baseline', '文档基线无效。') ?? content;
        const receiptId = optionalPayloadString(record, 'receiptId', '回执标识无效。');
        if (documentId.length === 0 || documentId.length > 256) throw new ParticipantError('invalid_input', '文档标识无效。');
        if (Buffer.byteLength(content, 'utf8') > MAX_HBS_TEXT_BYTES || Buffer.byteLength(baseline, 'utf8') > MAX_HBS_TEXT_BYTES) {
          throw new ParticipantError('file_too_large', 'HBS 文本超过 8 MiB 限制。');
        }
        const rawExpected = record.expectedRevision;
        let expectedRevision: number | null = null;
        if (rawExpected !== undefined && rawExpected !== null) {
          if (typeof rawExpected !== 'number' || !Number.isSafeInteger(rawExpected) || rawExpected < 0) {
            throw new ParticipantError('invalid_input', '预期修订版本无效。');
          }
          expectedRevision = rawExpected;
        }
        const kind = `plugin:${context.pluginId}:text`;
        const fingerprint = createHash('sha256').update(JSON.stringify({content, baseline, expectedRevision}), 'utf8').digest('hex');
        if (receiptId !== null && receiptId.length > 0) {
          const prior = await context.db.get<{fingerprint: string; result_json: string}>(
            'select fingerprint, result_json from hbs_commit_receipts where kind = ?1 and resource_id = ?2 and request_id = ?3',
            kind, documentId, receiptId,
          );
          if (prior !== undefined) {
            if (String(prior.fingerprint) !== fingerprint) {
              throw new ParticipantError('hbs_receipt_reused', '同一 HBS 请求标识已用于不同内容。');
            }
            return JSON.parse(String(prior.result_json)) as JsonValue;
          }
        }
        const current = await context.db.get<{revision: number | bigint}>(
          'select revision from hbs_text_documents where id = ?1',
          documentId,
        );
        let nextRevision: number;
        if (current === undefined) {
          if (expectedRevision !== null && expectedRevision !== 0) {
            throw new ParticipantError('revision_conflict', 'HBS 文档尚不存在，版本不匹配。', {currentRevision: 0});
          }
          nextRevision = 1;
          await context.db.run(
            'insert into hbs_text_documents (id, revision, content, baseline) values (?1, ?2, ?3, ?4)',
            [documentId, nextRevision, content, baseline],
          );
        } else {
          const currentRevision = Number(current.revision);
          if (expectedRevision !== null && expectedRevision !== currentRevision) {
            throw new ParticipantError('revision_conflict', `HBS 文档版本冲突；当前版本为 v${currentRevision}。`, {currentRevision});
          }
          nextRevision = currentRevision + 1;
          await context.db.run(
            'update hbs_text_documents set revision = ?2, content = ?3, baseline = ?4 where id = ?1 and revision = ?5',
            [documentId, nextRevision, content, baseline, currentRevision],
          );
        }
        const result = {
          documentId,
          revision: nextRevision,
          contentSha256: createHash('sha256').update(content, 'utf8').digest('hex'),
        };
        if (receiptId !== null && receiptId.length > 0) {
          await context.db.run(
            'insert into hbs_commit_receipts (kind, resource_id, request_id, fingerprint, result_json) values (?1, ?2, ?3, ?4, ?5)',
            [kind, documentId, receiptId, fingerprint, JSON.stringify(result)],
          );
        }
        return result;
      },
    },
    readReceipt: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, 'HBS 回执查询参数无效。');
        const kind = requirePluginHbsKind(record);
        const resourceId = requirePayloadString(record, 'resourceId', '资源标识无效。').trim();
        const requestId = requirePayloadString(record, 'requestId', '请求标识无效。').trim();
        if (resourceId.length === 0 || requestId.length === 0) {
          throw new ParticipantError('invalid_input', '资源标识和请求标识不能为空。');
        }
        const row = await context.db.get<{fingerprint: string; result_json: string}>(
          'select fingerprint, result_json from hbs_commit_receipts where kind = ?1 and resource_id = ?2 and request_id = ?3',
          [kind, resourceId, requestId],
        );
        if (row === undefined) return null;
        if (typeof row.fingerprint !== 'string' || typeof row.result_json !== 'string') {
          throw new ParticipantError('storage_error', 'HBS 提交回执存储格式无效。');
        }
        return {fingerprint: row.fingerprint, resultJson: row.result_json};
      },
    },
    saveReceipt: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, 'HBS 回执写入参数无效。');
        const kind = requirePluginHbsKind(record);
        const resourceId = requirePayloadString(record, 'resourceId', '资源标识无效。').trim();
        const requestId = requirePayloadString(record, 'requestId', '请求标识无效。').trim();
        const fingerprint = requirePayloadString(record, 'fingerprint', '请求摘要无效。').trim();
        const resultJson = requirePayloadString(record, 'resultJson', '回执内容无效。');
        if (resourceId.length === 0 || requestId.length === 0 || fingerprint.length === 0) {
          throw new ParticipantError('invalid_input', 'HBS 回执字段不能为空。');
        }
        await context.db.run(
          'insert into hbs_commit_receipts(kind, resource_id, request_id, fingerprint, result_json) values(?1, ?2, ?3, ?4, ?5)',
          [kind, resourceId, requestId, fingerprint, resultJson],
        );
        return {saved: true};
      },
    },
    readPreservation: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, 'HBS 保全读取参数无效。');
        const kind = requirePluginHbsKind(record);
        const resourceId = requirePayloadString(record, 'resourceId', '资源标识无效。').trim();
        if (resourceId.length === 0) {
          throw new ParticipantError('invalid_input', '资源标识不能为空。');
        }
        const row = await context.db.get<{checkpoint_json: string}>(
          'select checkpoint_json from hbs_preservations where kind = ?1 and resource_id = ?2',
          [kind, resourceId],
        );
        if (row === undefined) return null;
        if (typeof row.checkpoint_json !== 'string') {
          throw new ParticipantError('storage_error', 'HBS 保全检查点格式无效。');
        }
        return {checkpointJson: row.checkpoint_json};
      },
    },
    savePreservation: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, 'HBS 保全写入参数无效。');
        const kind = requirePluginHbsKind(record);
        const resourceId = requirePayloadString(record, 'resourceId', '资源标识无效。').trim();
        const checkpointJson = requirePayloadString(record, 'checkpointJson', '保全检查点内容无效。');
        if (resourceId.length === 0) {
          throw new ParticipantError('invalid_input', '资源标识不能为空。');
        }
        await context.db.run(
          "insert into hbs_preservations(kind, resource_id, checkpoint_json) values(?1, ?2, ?3) on conflict(kind, resource_id) do update set checkpoint_json = excluded.checkpoint_json, revision = hbs_preservations.revision + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
          [kind, resourceId, checkpointJson],
        );
        await context.db.run(
          'delete from hbs_preservation_assets where kind = ?1 and resource_id = ?2',
          [kind, resourceId],
        );
        const row = await context.db.get<{revision: number | bigint}>(
          'select revision from hbs_preservations where kind = ?1 and resource_id = ?2',
          [kind, resourceId],
        );
        if (row === undefined || (typeof row.revision !== 'number' && typeof row.revision !== 'bigint')) {
          throw new ParticipantError('storage_error', '无法读取保存后的 HBS 保全版本。');
        }
        return {revision: Number(row.revision)};
      },
    },
  });

  registry.register('core.docling', {
    latestParse: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '解析结果读取请求无效。');
        const attachmentId = requirePayloadString(record, 'attachmentId', '附件标识无效。').trim();
        const contentSha256 = requirePayloadString(record, 'contentSha256', '内容摘要无效。').trim();
        const includeJson = record.includeJson !== false;
        const parseOptionalPage = (value: unknown, field: string): number | null => {
          if (value === undefined || value === null) return null;
          if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
            throw new ParticipantError('invalid_input', `解析结果页码参数 ${field} 无效。`);
          }
          return value;
        };
        const pageIndex = parseOptionalPage(record.pageIndex, 'pageIndex');
        const reqStartPage = parseOptionalPage(record.startPage, 'startPage');
        const reqEndPage = parseOptionalPage(record.endPage, 'endPage');
        if (reqStartPage !== null && reqEndPage !== null && reqEndPage < reqStartPage) {
          throw new ParticipantError('invalid_input', '解析结果页码范围无效（endPage 不能小于 startPage）。');
        }
        const startPage = pageIndex ?? reqStartPage ?? reqEndPage;
        const endPage = pageIndex ?? reqEndPage ?? reqStartPage;
        if (attachmentId.length === 0 || contentSha256.length === 0) {
          throw new ParticipantError('invalid_input', '附件标识与内容摘要不能为空。');
        }
        const row = await context.db.get<{id: string; json_content: string}>(
          `select id, json_content from docling_parse_runs
           where attachment_id = ?1 and content_sha256 = ?2
             and parse_status in ('success', 'partial_success')
             and json_content is not null
           order by created_at desc, finished_at desc limit 1`,
          [attachmentId, contentSha256],
        );
        if (row !== undefined) {
          if (!includeJson) return {parse: {id: String(row.id)}, hasStaleParse: false};
          if (startPage !== null && endPage !== null) {
            let projected;
            try {
              projected = await projectPageRange(context.db, String(row.id), startPage, endPage);
            } catch {
              throw new ParticipantError('storage_error', '解析结果按页投影失败。');
            }
            if (Buffer.byteLength(projected.projectedJson) > 8 * 1024 * 1024) {
              throw new ParticipantError(
                'payload_too_large',
                `所选页码范围（第 ${startPage + 1}–${endPage + 1} 页，共 ${projected.totalPages} 页）的解析结果 JSON 超过 8 MiB 上限，请缩小 startPage / endPage 范围后重试。`,
              );
            }
            let jsonContent: JsonValue;
            try {jsonContent = JSON.parse(projected.projectedJson) as JsonValue;}
            catch {throw new ParticipantError('storage_error', '解析结果 JSON 已损坏。');}
            return {
              parse: {
                id: String(row.id),
                jsonContent,
                totalPages: projected.totalPages,
                startPage,
                endPage,
              },
              hasStaleParse: false,
            };
          }
          if (Buffer.byteLength(row.json_content) > 8 * 1024 * 1024) {
            // Try stripping embedded base64 PNGs inside SQLite JSONB first: 500-page textbooks with 150+ figures
            // frequently exceed 30 MiB raw only because of inline `image.uri` data URLs, while pure structure is ~2–4 MiB.
            const stripped = await projectStrippedFullDocument(context.db, String(row.id)).catch(() => null);
            if (stripped !== null && Buffer.byteLength(stripped.projectedJson) <= 8 * 1024 * 1024) {
              let jsonContent: JsonValue;
              try {jsonContent = JSON.parse(stripped.projectedJson) as JsonValue;}
              catch {throw new ParticipantError('storage_error', '解析结果 JSON 已损坏。');}
              return {
                parse: {id: String(row.id), jsonContent, totalPages: stripped.totalPages},
                hasStaleParse: false,
              };
            }
            const totalPages = stripped?.totalPages ?? await countDocumentPages(context.db, String(row.id)).catch(() => 0);
            const guidance = totalPages > 0
              ? `（共 ${totalPages} 页）；请使用 startPage / endPage（例如每次 10–25 页）分页读取，或先使用 view="outline" 获取目录、view="text" / research_search_sources 读取或检索正文。`
              : '。';
            throw new ParticipantError('payload_too_large', `解析结果 JSON 超过 8 MiB 上限${guidance}`);
          }
          let jsonContent: JsonValue;
          try {jsonContent = stripInlineImageUris(JSON.parse(row.json_content) as JsonValue);}
          catch {throw new ParticipantError('storage_error', '解析结果 JSON 已损坏。');}
          return {parse: {id: String(row.id), jsonContent}, hasStaleParse: false};
        }
        const stale = await context.db.get<{present: number | bigint}>(
          `select exists(
             select 1 from docling_parse_runs where attachment_id = ?1
               and parse_status in ('success', 'partial_success') and json_content is not null
           ) as present`,
          [attachmentId],
        );
        return {parse: null, hasStaleParse: Boolean(stale?.present)};
      },
    },
    forgetAttachmentParses: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '解析记录清理请求无效。');
        const attachmentId = requirePayloadString(record, 'attachmentId', '附件标识无效。').trim();
        if (attachmentId.length === 0) throw new ParticipantError('invalid_input', '附件标识不能为空。');
        try {
          const result = await context.db.run('delete from docling_parse_runs where attachment_id = ?1', [attachmentId]);
          return {deleted: result.changes};
        } catch (cause) {
          const code = (cause as {extendedCode?: number; errno?: number})?.extendedCode ?? (cause as {errno?: number})?.errno;
          if (code === 787 || code === 1811) {
            throw new ParticipantError('attachment_in_use', '附件解析结果仍被已保存的研究上下文引用，无法删除。');
          }
          throw cause;
        }
      },
    },
  });
}
