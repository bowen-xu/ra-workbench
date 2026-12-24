import {createHash, randomUUID} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat, mkdir, mkdtemp, open, readdir, readFile, realpath, rename, rm, type FileHandle} from 'node:fs/promises';
import {request as httpRequest, type IncomingMessage} from 'node:http';
import {request as httpsRequest} from 'node:https';
import path from 'node:path';
import {createGunzip} from 'node:zlib';
import {defineSerde, writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {FileLock, wouldBlock} from './docling/file-lock.mts';
import {
  closeDictionaryV3Handle,
  invalidateDictionaryCache,
  validateAssetName,
  type ImmutableDictionaryAssets,
} from './dictionary.mts';
import {
  decodeDictionaryV3Manifest,
  verifyDictionaryV3SqliteMeta,
} from './dictionary-v3.mts';

export const DICTIONARY_STATUS_EVENT = 'dictionary-status-changed';
export const DEFAULT_DICTIONARY_MANIFEST_URL = 'http://127.0.0.1:4174/dictionary/ecdict-v3/latest.json';
export const DICTIONARY_VERSION = 'ecdict-v3';
export const LEGACY_DICTIONARY_VERSION = 'ecdict-v2';

type SupportedDictionaryVersion = typeof DICTIONARY_VERSION | typeof LEGACY_DICTIONARY_VERSION;

const DEFAULT_TOTAL_SHARDS = 256;
const PROGRESS_EMIT_INTERVAL_MS = 150;
const CONNECT_TIMEOUT_MS = 10_000;
const MANIFEST_TIMEOUT_MS = 15_000;
const ARCHIVE_TIMEOUT_MS = 1_800_000;
const MAX_LATEST_MANIFEST_BYTES = 64 * 1024;
const MAX_ARCHIVE_BYTES = 1024 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_ASSET_BYTES = 2_000_000;
const MAX_INNER_MANIFEST_BYTES = 100_000;
const MAX_LICENSE_BYTES = 256 * 1024;
const MAX_V3_SPELL_GZIP_BYTES = 32 * 1024 * 1024;
const MAX_V3_SQLITE_BYTES = 1024 * 1024 * 1024;
const MAX_ARCHIVE_FILE_COUNT = 1024;
const YIELD_EVERY_CHUNKS = 8;

const V3_ALLOWED_FILES = new Set([
  'manifest.json',
  'LICENSE.txt',
  'spell-lexicon.bin.gz',
  'definitions.sqlite3',
]);

export type DictionaryDownloadState =
  | 'not_installed'
  | 'downloading'
  | 'verifying'
  | 'extracting'
  | 'building'
  | 'ready'
  | 'cancelled'
  | 'failed';

export interface DictionaryDownloadStatus {
  readonly state: DictionaryDownloadState;
  readonly source: 'local' | 'bundled' | null;
  readonly installedVersion: string | null;
  readonly upgradeAvailable: boolean;
  readonly progressPercent: number;
  readonly downloadedBytes: number;
  readonly totalBytes: number;
  readonly processedShards: number;
  readonly totalShards: number;
  readonly installedBytes: number;
  readonly lastError: string | null;
}

const safeUintShape = {
  kind: 'transform' as const,
  shape: {kind: 'u64' as const},
  decode: (value: unknown): number => {
    if (typeof value !== 'bigint' || value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error('DICTIONARY_STATUS_INTEGER_OUT_OF_RANGE');
    }
    return Number(value);
  },
  encode: (value: unknown): bigint => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      throw new Error('DICTIONARY_STATUS_INTEGER_INVALID');
    }
    return BigInt(value);
  },
};

export const DictionaryDownloadStatusSerde = defineSerde<DictionaryDownloadStatus>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    state: {shape: {kind: 'string'}},
    source: {shape: {kind: 'option', item: {kind: 'string'}}},
    installedVersion: {shape: {kind: 'option', item: {kind: 'string'}}},
    upgradeAvailable: {shape: {kind: 'bool'}},
    progressPercent: {shape: {kind: 'u32'}},
    downloadedBytes: {shape: safeUintShape},
    totalBytes: {shape: safeUintShape},
    processedShards: {shape: {kind: 'u32'}},
    totalShards: {shape: {kind: 'u32'}},
    installedBytes: {shape: safeUintShape},
    lastError: {shape: {kind: 'option', item: {kind: 'string'}}},
  },
});

export interface DictionaryReleaseManifest {
  readonly schemaVersion: 1;
  readonly version: SupportedDictionaryVersion;
  readonly corpus: string;
  readonly ref: string;
  readonly entryCount: number;
  readonly fileCount: number;
  readonly uncompressedBytes: number;
  readonly archive: {
    readonly path: string;
    readonly sizeBytes: number;
    readonly sha256: string;
  };
}

export interface DictionaryManagerOptions {
  readonly rootDirectory: string;
  readonly emit?: (event: string, payload: JsonValue) => void | Promise<void>;
  readonly bundledAssets?: ImmutableDictionaryAssets | null;
  readonly manifestUrl?: string | (() => string);
}

interface InnerManifestFile {
  readonly bytes: number;
  readonly sha256: string;
}

interface InnerManifest {
  readonly files: Readonly<Record<string, InnerManifestFile>>;
  readonly suggestions?: Readonly<Record<string, InnerManifestFile>>;
}

class DictionaryAbortError extends Error {
  constructor() {
    super('DICTIONARY_DOWNLOAD_CANCELLED');
    this.name = 'DictionaryAbortError';
  }
}

class DictionarySafeError extends Error {
  constructor(message: string, options?: {cause?: unknown}) {
    super(message, options);
    this.name = 'DictionarySafeError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAbortError(cause: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (cause instanceof DictionaryAbortError) return true;
  return cause instanceof Error && cause.name === 'AbortError';
}

function sanitizeErrorMessage(cause: unknown): string {
  if (cause instanceof DictionarySafeError) return cause.message;
  if (typeof cause === 'string' && cause.trim().length > 0) {
    return cause.replace(/\s+/gu, ' ').trim().slice(0, 200);
  }
  const raw = cause instanceof Error ? cause.message : '';
  const code = cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string' ? cause.code : '';
  if (code === 'ENOSPC') return '磁盘空间不足，无法安装离线词库';
  if (code === 'EACCES' || code === 'EPERM') return '本地词库目录无写入权限';
  if (raw) {
    const cleaned = raw.replace(/\s+/gu, ' ').trim().slice(0, 160);
    return `离线词库处理失败（${cleaned}）`;
  }
  return '离线词库下载或安装失败，请稍后重试';
}

function isAllowedDictionaryArchiveFile(name: string, version: SupportedDictionaryVersion): boolean {
  if (version === DICTIONARY_VERSION) {
    return V3_ALLOWED_FILES.has(name);
  }
  if (name === 'LICENSE.txt') return true;
  try {
    validateAssetName(name);
    return true;
  } catch {
    return false;
  }
}

function maxExtractedBytesForFile(name: string, version: SupportedDictionaryVersion): number {
  if (name === 'manifest.json') return MAX_INNER_MANIFEST_BYTES;
  if (name === 'LICENSE.txt') return MAX_LICENSE_BYTES;
  if (version === DICTIONARY_VERSION) {
    if (name === 'spell-lexicon.bin.gz') return MAX_V3_SPELL_GZIP_BYTES;
    if (name === 'definitions.sqlite3') return MAX_V3_SQLITE_BYTES;
  }
  return MAX_ASSET_BYTES;
}

function yieldEventLoop(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

/** Match Docling's manifest URL validation: HTTPS or loopback HTTP only, ending in `/latest.json`. */
export function validateDictionaryManifestUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch (cause) {
    throw new DictionarySafeError('词库源地址格式无效', {cause});
  }
  const loopbackHttp = url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
  if (!(url.protocol === 'https:' || loopbackHttp)
    || url.username || url.password || url.search || url.hash
    || !url.pathname.endsWith('/latest.json')) {
    throw new DictionarySafeError('词库源地址仅支持 HTTPS 或本机回环地址（127.0.0.1 / localhost）的 latest.json');
  }
  return url;
}

function decodeReleaseManifest(value: unknown): DictionaryReleaseManifest {
  if (!isRecord(value)) throw new DictionarySafeError('词库发布清单格式无效');
  const allowedTop = ['schemaVersion', 'version', 'corpus', 'ref', 'entryCount', 'fileCount', 'uncompressedBytes', 'archive'];
  if (Object.keys(value).some(key => !allowedTop.includes(key))) {
    throw new DictionarySafeError('词库发布清单包含未知字段');
  }
  if (
    value.schemaVersion !== 1
    || (value.version !== DICTIONARY_VERSION && value.version !== LEGACY_DICTIONARY_VERSION)
    || typeof value.corpus !== 'string' || value.corpus.trim().length === 0 || value.corpus.length > 128
    || typeof value.ref !== 'string' || !/^[A-Za-z0-9._-]{4,64}$/u.test(value.ref)
    || typeof value.entryCount !== 'number' || !Number.isSafeInteger(value.entryCount) || value.entryCount < 1
    || typeof value.fileCount !== 'number' || !Number.isSafeInteger(value.fileCount) || value.fileCount < 2 || value.fileCount > MAX_ARCHIVE_FILE_COUNT
    || typeof value.uncompressedBytes !== 'number' || !Number.isSafeInteger(value.uncompressedBytes)
    || value.uncompressedBytes < 1 || value.uncompressedBytes > MAX_UNCOMPRESSED_BYTES
    || !isRecord(value.archive)
  ) {
    throw new DictionarySafeError('词库发布清单字段无效或版本不兼容');
  }
  const version: SupportedDictionaryVersion = value.version;
  const archive = value.archive;
  const allowedArchive = ['path', 'sizeBytes', 'sha256'];
  if (Object.keys(archive).some(key => !allowedArchive.includes(key))) {
    throw new DictionarySafeError('词库压缩包元数据包含未知字段');
  }
  if (
    typeof archive.path !== 'string'
    || !/^[A-Za-z0-9._-]+\.tar\.gz$/u.test(archive.path)
    || archive.path.includes('..')
    || typeof archive.sizeBytes !== 'number' || !Number.isSafeInteger(archive.sizeBytes)
    || archive.sizeBytes < 1 || archive.sizeBytes > MAX_ARCHIVE_BYTES
    || typeof archive.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(archive.sha256)
  ) {
    throw new DictionarySafeError('词库压缩包元数据无效');
  }
  return {
    schemaVersion: 1,
    version,
    corpus: value.corpus,
    ref: value.ref,
    entryCount: value.entryCount,
    fileCount: value.fileCount,
    uncompressedBytes: value.uncompressedBytes,
    archive: {
      path: archive.path,
      sizeBytes: archive.sizeBytes,
      sha256: archive.sha256,
    },
  };
}

function decodeInnerManifest(value: unknown): InnerManifest {
  if (!isRecord(value) || value.format !== 1 || value.schema !== 'entry-tuples-v1'
    || value.sharding !== 'sha256-prefix-2' || !isRecord(value.files)) {
    throw new DictionarySafeError('离线词库内部索引格式无效');
  }
  const decodeFile = (entry: unknown): InnerManifestFile => {
    if (!isRecord(entry) || typeof entry.bytes !== 'number' || !Number.isInteger(entry.bytes)
      || entry.bytes < 1 || entry.bytes > MAX_ASSET_BYTES
      || typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(entry.sha256)) {
      throw new DictionarySafeError('离线词库分片校验信息损坏');
    }
    return {bytes: entry.bytes, sha256: entry.sha256};
  };
  const files: Record<string, InnerManifestFile> = {};
  for (const [key, entry] of Object.entries(value.files)) {
    if (!/^[0-9a-f]{2}$/u.test(key)) throw new DictionarySafeError('离线词库分片索引名称无效');
    files[key] = decodeFile(entry);
  }
  let suggestions: Record<string, InnerManifestFile> | undefined;
  if (value.suggestions !== undefined) {
    if (!isRecord(value.suggestions) || value.suggestions.schema !== 'strip-and-spelling-v1'
      || !isRecord(value.suggestions.files)) {
      throw new DictionarySafeError('离线词库拼写候选索引损坏');
    }
    suggestions = {};
    for (const [name, entry] of Object.entries(value.suggestions.files)) {
      if (!/^spelling-(0[3-9]|[12][0-9]|3[0-2])\.json$/u.test(name)) {
        throw new DictionarySafeError('离线词库拼写索引名称无效');
      }
      suggestions[name] = decodeFile(entry);
    }
  }
  return {files, ...(suggestions ? {suggestions} : {})};
}

function formatHttpError(url: URL, cause: unknown): DictionarySafeError {
  if (cause instanceof DictionarySafeError) return cause;
  const code = cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string' ? cause.code : '';
  const message = cause instanceof Error ? cause.message : '';
  if (code === 'ECONNREFUSED' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
    return new DictionarySafeError(`无法连接本地资源服务（${url.origin}），请先启动 core:serve 或检查词库源地址`, {cause});
  }
  if (code === 'ENOTFOUND') {
    return new DictionarySafeError(`无法解析词库服务主机（${url.hostname}），请检查词库源地址`, {cause});
  }
  if (message === 'DICTIONARY_REQUEST_TIMEOUT' || message === 'DICTIONARY_CONNECT_TIMEOUT') {
    return new DictionarySafeError(`连接词库服务超时（${url.origin}），请检查服务状态后重试`, {cause});
  }
  return new DictionarySafeError(`词库下载连接异常（${code || 'network_error'}），请重试`, {cause});
}

function requestStream(url: URL, timeoutMs: number, signal: AbortSignal): Promise<IncomingMessage> {
  if (signal.aborted) return Promise.reject(new DictionaryAbortError());
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {method: 'GET'});
    let settled = false;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      action();
    };
    const cleanupTimers = () => {
      clearTimeout(timeout);
      clearTimeout(connecting);
      signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      req.destroy(new DictionaryAbortError());
      finish(() => {
        cleanupTimers();
        reject(new DictionaryAbortError());
      });
    };
    signal.addEventListener('abort', onAbort, {once: true});
    const timeout = setTimeout(() => req.destroy(new Error('DICTIONARY_REQUEST_TIMEOUT')), timeoutMs);
    const connecting = setTimeout(() => req.destroy(new Error('DICTIONARY_CONNECT_TIMEOUT')), CONNECT_TIMEOUT_MS);

    req.once('socket', socket => {
      if (!socket.connecting) clearTimeout(connecting);
      else socket.once(url.protocol === 'https:' ? 'secureConnect' : 'connect', () => clearTimeout(connecting));
    });
    req.on('error', cause => {
      finish(() => {
        cleanupTimers();
        if (isAbortError(cause, signal)) reject(new DictionaryAbortError());
        else reject(formatHttpError(url, cause));
      });
    });
    req.once('response', response => {
      clearTimeout(connecting);
      // Keep a persistent no-op error listener so destroying the response after
      // cancellation/timeout never surfaces as an uncaught stream 'error' event.
      response.on('error', () => undefined);
      const onResponseAbort = () => {
        response.destroy(new DictionaryAbortError());
      };
      signal.addEventListener('abort', onResponseAbort, {once: true});
      const cleanupResponse = () => {
        clearTimeout(timeout);
        signal.removeEventListener('abort', onAbort);
        signal.removeEventListener('abort', onResponseAbort);
      };
      response.once('end', cleanupResponse);
      response.once('close', cleanupResponse);

      const status = response.statusCode ?? 0;
      if (status < 200 || status >= 300) {
        response.destroy();
        cleanupResponse();
        const error = status === 404
          ? new DictionarySafeError(`资源服务未找到离线词库（HTTP 404，${url.pathname}），请先发布词库包或检查服务目录`)
          : new DictionarySafeError(`词库下载请求失败（HTTP ${status || 'unknown'}）`);
        finish(() => reject(error));
        return;
      }
      finish(() => resolve(response));
    });
    req.end();
  });
}

function parseTarOctal(buffer: Buffer, start: number, length: number): number {
  const slice = buffer.subarray(start, start + length);
  // Base-256 extension (GNU/POSIX) for large sizes.
  if ((slice[0] ?? 0) & 0x80) {
    let result = 0;
    for (let i = 1; i < slice.length; i += 1) {
      result = result * 256 + (slice[i] ?? 0);
      if (!Number.isSafeInteger(result)) throw new DictionarySafeError('词库压缩包文件大小超出安全范围');
    }
    return result;
  }
  const text = slice.toString('ascii').replace(/\0.*$/u, '').trim();
  if (text === '') return 0;
  if (!/^[0-7]+$/u.test(text)) throw new DictionarySafeError('词库压缩包头部数值无效');
  const parsed = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new DictionarySafeError('词库压缩包文件大小无效');
  return parsed;
}

function parseTarString(buffer: Buffer, start: number, length: number): string {
  const slice = buffer.subarray(start, start + length);
  const nul = slice.indexOf(0);
  return (nul === -1 ? slice : slice.subarray(0, nul)).toString('utf8');
}

function verifyTarChecksum(header: Buffer): void {
  const expected = parseTarOctal(header, 148, 8);
  let unsignedSum = 0;
  for (let i = 0; i < 512; i += 1) {
    unsignedSum += i >= 148 && i < 156 ? 0x20 : header[i]!;
  }
  if (unsignedSum !== expected) {
    throw new DictionarySafeError('离线词库压缩包头部校验失败');
  }
}

function isZeroBlock(block: Buffer): boolean {
  for (let i = 0; i < 512; i += 1) {
    if (block[i] !== 0) return false;
  }
  return true;
}

interface ExtractedFileRecord {
  readonly bytes: number;
  readonly sha256: string;
}

/** Strict streaming gunzip + POSIX USTAR tar extractor with per-chunk abort checks. */
async function extractTarGzArchive(
  archivePath: string,
  destinationDirectory: string,
  options: {
    readonly version: SupportedDictionaryVersion;
    readonly maxUncompressedBytes: number;
    readonly maxFileCount: number;
    readonly signal: AbortSignal;
    readonly onFileExtracted: (name: string) => void;
  },
): Promise<Map<string, ExtractedFileRecord>> {
  const {signal} = options;
  if (signal.aborted) throw new DictionaryAbortError();
  await mkdir(destinationDirectory, {recursive: true});

  const readStream = createReadStream(archivePath, {highWaterMark: 64 * 1024});
  const gunzip = createGunzip();
  // Persistent error listeners prevent uncaught stream 'error' events during abort/teardown.
  readStream.on('error', cause => {
    if (!gunzip.destroyed) gunzip.destroy(cause);
  });
  gunzip.on('error', () => undefined);
  readStream.pipe(gunzip);

  const onAbort = () => {
    readStream.unpipe(gunzip);
    readStream.destroy();
    if (!gunzip.destroyed) gunzip.destroy(new DictionaryAbortError());
  };
  signal.addEventListener('abort', onAbort, {once: true});

  const extracted = new Map<string, ExtractedFileRecord>();
  let mode: 'header' | 'file' | 'padding' | 'eof' = 'header';
  let headerBuffer = Buffer.alloc(0);
  let zeroBlocks = 0;
  let currentFileName = '';
  let currentHandle: FileHandle | null = null;
  let currentDigest = createHash('sha256');
  let currentExpectedSize = 0;
  let currentRemaining = 0;
  let currentPadding = 0;
  let totalUncompressed = 0;
  let chunksSinceYield = 0;

  const closeCurrentHandle = async (): Promise<void> => {
    const handle = currentHandle;
    currentHandle = null;
    if (handle !== null) await handle.close();
  };

  try {
    for await (const rawChunk of gunzip) {
      if (signal.aborted) throw new DictionaryAbortError();
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      let offset = 0;

      while (offset < chunk.length) {
        if (signal.aborted) throw new DictionaryAbortError();
        if (mode === 'eof') {
          // Ignore trailing NUL padding after end-of-archive blocks.
          offset = chunk.length;
          break;
        }
        if (mode === 'header') {
          const needed = 512 - headerBuffer.length;
          const take = Math.min(needed, chunk.length - offset);
          const slice = chunk.subarray(offset, offset + take);
          headerBuffer = headerBuffer.length === 0 ? Buffer.from(slice) : Buffer.concat([headerBuffer, slice]);
          offset += take;
          if (headerBuffer.length < 512) continue;

          const header = headerBuffer;
          headerBuffer = Buffer.alloc(0);
          if (isZeroBlock(header)) {
            zeroBlocks += 1;
            if (zeroBlocks >= 2) mode = 'eof';
            continue;
          }
          zeroBlocks = 0;
          verifyTarChecksum(header);

          const rawName = parseTarString(header, 0, 100);
          const rawPrefix = parseTarString(header, 345, 155);
          const fullName = rawPrefix ? `${rawPrefix}/${rawName}` : rawName;
          const normalized = fullName.replace(/^\.\//u, '');
          const typeflag = header[156] ?? 0;
          const size = parseTarOctal(header, 124, 12);

          // Allow a benign root directory entry (`./` or `.`) only.
          if (typeflag === 0x35) {
            if (normalized === '' || normalized === '.') {
              if (size !== 0) throw new DictionarySafeError('离线词库压缩包目录条目异常');
              continue;
            }
            throw new DictionarySafeError('离线词库压缩包不允许包含子目录');
          }
          // Reject symlinks, hardlinks, devices, FIFOs, PAX/GNU extensions.
          if (typeflag !== 0 && typeflag !== 0x30) {
            throw new DictionarySafeError('离线词库压缩包包含不支持的条目类型');
          }
          if (!normalized || normalized.includes('/') || normalized.includes('\\') || normalized.includes('..') || normalized.includes('\0')) {
            throw new DictionarySafeError('离线词库压缩包包含非法路径');
          }
          if (!isAllowedDictionaryArchiveFile(normalized, options.version)) {
            throw new DictionarySafeError(`离线词库压缩包包含未授权文件（${normalized.slice(0, 48)}）`);
          }
          if (extracted.has(normalized)) {
            throw new DictionarySafeError(`离线词库压缩包包含重复文件（${normalized}）`);
          }
          if (extracted.size >= options.maxFileCount) {
            throw new DictionarySafeError('离线词库压缩包文件数量超出上限');
          }
          if (size > maxExtractedBytesForFile(normalized, options.version)) {
            throw new DictionarySafeError(`离线词库文件大小超出限制（${normalized}）`);
          }
          totalUncompressed += size;
          if (totalUncompressed > options.maxUncompressedBytes || totalUncompressed > MAX_UNCOMPRESSED_BYTES) {
            throw new DictionarySafeError('离线词库解压后体积超出清单限制');
          }

          currentFileName = normalized;
          currentExpectedSize = size;
          currentRemaining = size;
          currentPadding = (512 - (size % 512)) % 512;
          currentDigest = createHash('sha256');
          currentHandle = await open(path.join(destinationDirectory, normalized), 'wx', 0o600);

          if (size === 0) {
            await closeCurrentHandle();
            extracted.set(normalized, {bytes: 0, sha256: currentDigest.digest('hex')});
            options.onFileExtracted(normalized);
            mode = 'header';
          } else {
            mode = 'file';
          }
          continue;
        }

        if (mode === 'file') {
          const take = Math.min(currentRemaining, chunk.length - offset);
          const part = chunk.subarray(offset, offset + take);
          offset += take;
          currentRemaining -= take;
          currentDigest.update(part);
          await currentHandle!.writeFile(part);

          if (currentRemaining === 0) {
            await closeCurrentHandle();
            extracted.set(currentFileName, {
              bytes: currentExpectedSize,
              sha256: currentDigest.digest('hex'),
            });
            options.onFileExtracted(currentFileName);
            mode = currentPadding > 0 ? 'padding' : 'header';
          }
          continue;
        }

        if (mode === 'padding') {
          const skip = Math.min(currentPadding, chunk.length - offset);
          offset += skip;
          currentPadding -= skip;
          if (currentPadding === 0) mode = 'header';
        }
      }

      chunksSinceYield += 1;
      if (chunksSinceYield >= YIELD_EVERY_CHUNKS) {
        chunksSinceYield = 0;
        await yieldEventLoop();
      }
    }

    if (signal.aborted) throw new DictionaryAbortError();
    if (mode === 'file' || mode === 'padding' || headerBuffer.length !== 0) {
      throw new DictionarySafeError('离线词库压缩包不完整或已截断');
    }
    return extracted;
  } catch (cause) {
    if (isAbortError(cause, signal)) throw new DictionaryAbortError();
    if (cause instanceof DictionarySafeError) throw cause;
    throw new DictionarySafeError('离线词库压缩包解压失败，文件可能已损坏', {cause});
  } finally {
    signal.removeEventListener('abort', onAbort);
    readStream.unpipe(gunzip);
    readStream.destroy();
    gunzip.destroy();
    await closeCurrentHandle().catch(() => undefined);
  }
}

async function computeSafeDirectoryBytes(directory: string): Promise<number> {
  const info = await lstat(directory);
  if (info.isSymbolicLink()) {
    throw new DictionarySafeError('离线词库目录含符号链接，无法安全访问');
  }
  if (info.isFile()) return info.size;
  if (!info.isDirectory()) return 0;
  let total = 0;
  for (const entry of await readdir(directory)) {
    total += await computeSafeDirectoryBytes(path.join(directory, entry));
  }
  return total;
}

async function resolveLocalFileSafely(
  localDictionaryDir: string,
  version: SupportedDictionaryVersion,
  relativePath: string,
): Promise<string | null> {
  const prefix = `dictionary/${version}/`;
  if (!relativePath.startsWith(prefix)) return null;
  const name = relativePath.slice(prefix.length);
  if (version === DICTIONARY_VERSION) {
    if (!V3_ALLOWED_FILES.has(name)) return null;
  } else {
    try {
      validateAssetName(name);
    } catch {
      return null;
    }
  }
  let dirInfo;
  try {
    dirInfo = await lstat(localDictionaryDir);
  } catch (cause) {
    if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT') return null;
    throw cause;
  }
  if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) return null;

  const target = path.join(localDictionaryDir, name);
  let fileInfo;
  try {
    fileInfo = await lstat(target);
  } catch (cause) {
    if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT') return null;
    throw cause;
  }
  if (fileInfo.isSymbolicLink() || !fileInfo.isFile()) return null;
  const resolvedRoot = await realpath(localDictionaryDir);
  const resolvedTarget = await realpath(target);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return resolvedTarget;
}

async function readLocalAssetSafely(
  localDictionaryDir: string,
  version: SupportedDictionaryVersion,
  relativePath: string,
): Promise<{readonly bytes: Uint8Array} | null> {
  const resolvedTarget = await resolveLocalFileSafely(localDictionaryDir, version, relativePath);
  if (resolvedTarget === null) return null;
  const data = await readFile(resolvedTarget);
  return {bytes: data};
}

async function hasLocalDictionaryInstalled(
  localDictionaryDir: string,
  version: SupportedDictionaryVersion,
): Promise<boolean> {
  const manifest = await resolveLocalFileSafely(localDictionaryDir, version, `dictionary/${version}/manifest.json`);
  return manifest !== null;
}

function initialStatus(): DictionaryDownloadStatus {
  return {
    state: 'not_installed',
    source: null,
    installedVersion: null,
    upgradeAvailable: false,
    progressPercent: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    processedShards: 0,
    totalShards: DEFAULT_TOTAL_SHARDS,
    installedBytes: 0,
    lastError: null,
  };
}

interface ActiveDownload {
  readonly controller: AbortController;
  readonly task: Promise<void>;
}

interface ProbedInstallation {
  readonly source: 'local' | 'bundled';
  readonly installedVersion: SupportedDictionaryVersion;
  readonly upgradeAvailable: boolean;
  readonly installedBytes: number;
  readonly totalShards: number;
}

/**
 * Manages on-demand download, verification, extraction, atomic installation,
 * layered asset resolution, cache invalidation, SQLite handle lifecycle, and
 * deletion of `ecdict-v3` (with graceful `ecdict-v2` compatibility & migration).
 */
export class DictionaryManager {
  readonly rootDirectory: string;
  readonly v3DictionaryDirectory: string;
  readonly legacyDictionaryDirectory: string;
  readonly assets: ImmutableDictionaryAssets;

  private readonly emitEvent: ((event: string, payload: JsonValue) => void | Promise<void>) | undefined;
  private readonly resolveManifestUrl: () => string;
  private bundledAssets: ImmutableDictionaryAssets | null;
  private statusSnapshot: DictionaryDownloadStatus = initialStatus();
  private lastInstalledVersion: SupportedDictionaryVersion | null = null;
  private active: ActiveDownload | null = null;
  private lastProgressEmitMs = 0;

  constructor(options: DictionaryManagerOptions) {
    this.rootDirectory = path.resolve(options.rootDirectory);
    this.v3DictionaryDirectory = path.join(this.rootDirectory, DICTIONARY_VERSION);
    this.legacyDictionaryDirectory = path.join(this.rootDirectory, LEGACY_DICTIONARY_VERSION);
    this.emitEvent = options.emit;
    this.bundledAssets = options.bundledAssets ?? null;
    const configured = options.manifestUrl;
    this.resolveManifestUrl = typeof configured === 'function'
      ? configured
      : () => configured ?? process.env.RESEARCH_ASSISTANT_DICTIONARY_MANIFEST_URL ?? DEFAULT_DICTIONARY_MANIFEST_URL;

    // Single stable layered ImmutableDictionaryAssets instance so dictionary.mts
    // WeakMap<ImmutableDictionaryAssets, LexiconCache> stays warm across calls
    // and is invalidated atomically whenever local installation changes.
    this.assets = {
      get: async (relativePath: string) => {
        if (relativePath.startsWith(`dictionary/${DICTIONARY_VERSION}/`)) {
          if (await hasLocalDictionaryInstalled(this.v3DictionaryDirectory, DICTIONARY_VERSION)) {
            return readLocalAssetSafely(this.v3DictionaryDirectory, DICTIONARY_VERSION, relativePath);
          }
          if (this.bundledAssets !== null) {
            return this.bundledAssets.get(relativePath);
          }
          return null;
        }
        if (relativePath.startsWith(`dictionary/${LEGACY_DICTIONARY_VERSION}/`)) {
          if (await hasLocalDictionaryInstalled(this.legacyDictionaryDirectory, LEGACY_DICTIONARY_VERSION)) {
            return readLocalAssetSafely(this.legacyDictionaryDirectory, LEGACY_DICTIONARY_VERSION, relativePath);
          }
          if (this.bundledAssets !== null) {
            return this.bundledAssets.get(relativePath);
          }
          return null;
        }
        return null;
      },
      resolveLocalPath: async (relativePath: string) => {
        if (relativePath.startsWith(`dictionary/${DICTIONARY_VERSION}/`)) {
          if (await hasLocalDictionaryInstalled(this.v3DictionaryDirectory, DICTIONARY_VERSION)) {
            return resolveLocalFileSafely(this.v3DictionaryDirectory, DICTIONARY_VERSION, relativePath);
          }
          if (this.bundledAssets?.resolveLocalPath) {
            return this.bundledAssets.resolveLocalPath(relativePath);
          }
          return null;
        }
        return null;
      },
    };
  }

  get localDictionaryDirectory(): string {
    return this.lastInstalledVersion === LEGACY_DICTIONARY_VERSION
      ? this.legacyDictionaryDirectory
      : this.v3DictionaryDirectory;
  }

  static fromApp(app: {appDataDirectory(): string; emit(name: string, payload: JsonValue): Promise<void>}): DictionaryManager {
    return new DictionaryManager({
      rootDirectory: path.join(app.appDataDirectory(), 'dictionary'),
      emit: (name, payload) => app.emit(name, payload),
    });
  }

  setBundledAssets(assets: ImmutableDictionaryAssets | null): void {
    if (this.bundledAssets === assets) return;
    this.bundledAssets = assets;
    invalidateDictionaryCache(this.assets);
  }

  private emitStatus(status: DictionaryDownloadStatus, force: boolean): void {
    this.statusSnapshot = status;
    const now = performance.now();
    if (!force && now - this.lastProgressEmitMs < PROGRESS_EMIT_INTERVAL_MS) return;
    this.lastProgressEmitMs = now;
    if (!this.emitEvent) return;
    try {
      const encoded = writeShape(DictionaryDownloadStatusSerde.shape, status);
      const result = this.emitEvent(DICTIONARY_STATUS_EVENT, encoded);
      if (result && typeof result.catch === 'function') {
        void result.catch(() => undefined);
      }
    } catch {
      // Event delivery never owns or fails the download operation.
    }
  }

  private async probeInstalledStatus(): Promise<ProbedInstallation | null> {
    // 1. Prefer local ecdict-v3
    const localV3Manifest = await readLocalAssetSafely(
      this.v3DictionaryDirectory,
      DICTIONARY_VERSION,
      `dictionary/${DICTIONARY_VERSION}/manifest.json`,
    );
    if (localV3Manifest !== null) {
      try {
        const parsed = decodeDictionaryV3Manifest(JSON.parse(Buffer.from(localV3Manifest.bytes).toString('utf8')));
        const spellFile = await resolveLocalFileSafely(
          this.v3DictionaryDirectory,
          DICTIONARY_VERSION,
          `dictionary/${DICTIONARY_VERSION}/spell-lexicon.bin.gz`,
        );
        const sqliteFile = await resolveLocalFileSafely(
          this.v3DictionaryDirectory,
          DICTIONARY_VERSION,
          `dictionary/${DICTIONARY_VERSION}/definitions.sqlite3`,
        );
        if (spellFile !== null && sqliteFile !== null) {
          const installedBytes = await computeSafeDirectoryBytes(this.v3DictionaryDirectory);
          this.lastInstalledVersion = DICTIONARY_VERSION;
          return {
            source: 'local',
            installedVersion: DICTIONARY_VERSION,
            upgradeAvailable: false,
            installedBytes,
            totalShards: parsed.definitions.blockCount || 1,
          };
        }
      } catch {
        // Corrupt or symlink-tainted local v3 installation is treated as unavailable.
      }
    }

    // 2. Fallback to local legacy ecdict-v2 (remains usable, exposes upgradeAvailable: true)
    const localV2Manifest = await readLocalAssetSafely(
      this.legacyDictionaryDirectory,
      LEGACY_DICTIONARY_VERSION,
      `dictionary/${LEGACY_DICTIONARY_VERSION}/manifest.json`,
    );
    if (localV2Manifest !== null) {
      try {
        const parsed = decodeInnerManifest(JSON.parse(Buffer.from(localV2Manifest.bytes).toString('utf8')));
        const installedBytes = await computeSafeDirectoryBytes(this.legacyDictionaryDirectory);
        const totalShards = Object.keys(parsed.files).length || DEFAULT_TOTAL_SHARDS;
        this.lastInstalledVersion = LEGACY_DICTIONARY_VERSION;
        return {
          source: 'local',
          installedVersion: LEGACY_DICTIONARY_VERSION,
          upgradeAvailable: true,
          installedBytes,
          totalShards,
        };
      } catch {
        // Corrupt or symlink-tainted local v2 installation is treated as unavailable.
      }
    }

    // 3. Fallback to bundled assets (v3 first, then v2)
    if (this.bundledAssets !== null) {
      try {
        const bundledV3 = await this.bundledAssets.get(`dictionary/${DICTIONARY_VERSION}/manifest.json`);
        if (bundledV3 !== null) {
          const parsed = decodeDictionaryV3Manifest(JSON.parse(Buffer.from(bundledV3.bytes).toString('utf8')));
          this.lastInstalledVersion = DICTIONARY_VERSION;
          return {
            source: 'bundled',
            installedVersion: DICTIONARY_VERSION,
            upgradeAvailable: false,
            installedBytes: 0,
            totalShards: parsed.definitions.blockCount || 1,
          };
        }
      } catch {
        // Ignore unreadable bundled v3 manifest.
      }
      try {
        const bundledV2 = await this.bundledAssets.get(`dictionary/${LEGACY_DICTIONARY_VERSION}/manifest.json`);
        if (bundledV2 !== null) {
          const parsed = decodeInnerManifest(JSON.parse(Buffer.from(bundledV2.bytes).toString('utf8')));
          const totalShards = Object.keys(parsed.files).length || DEFAULT_TOTAL_SHARDS;
          this.lastInstalledVersion = LEGACY_DICTIONARY_VERSION;
          return {
            source: 'bundled',
            installedVersion: LEGACY_DICTIONARY_VERSION,
            upgradeAvailable: true,
            installedBytes: 0,
            totalShards,
          };
        }
      } catch {
        // Ignore unreadable bundled v2 manifest.
      }
    }

    this.lastInstalledVersion = null;
    return null;
  }

  async getStatus(): Promise<DictionaryDownloadStatus> {
    if (this.active !== null) {
      return {...this.statusSnapshot};
    }
    const installed = await this.probeInstalledStatus();
    if (installed !== null) {
      this.statusSnapshot = {
        state: 'ready',
        source: installed.source,
        installedVersion: installed.installedVersion,
        upgradeAvailable: installed.upgradeAvailable,
        progressPercent: 100,
        downloadedBytes: this.statusSnapshot.state === 'ready' ? this.statusSnapshot.downloadedBytes : 0,
        totalBytes: this.statusSnapshot.state === 'ready' ? this.statusSnapshot.totalBytes : 0,
        processedShards: installed.totalShards,
        totalShards: installed.totalShards,
        installedBytes: installed.installedBytes,
        lastError: null,
      };
      return {...this.statusSnapshot};
    }
    if (this.statusSnapshot.state === 'cancelled' || this.statusSnapshot.state === 'failed') {
      return {
        ...this.statusSnapshot,
        source: null,
        installedVersion: null,
        upgradeAvailable: false,
        installedBytes: 0,
      };
    }
    this.statusSnapshot = initialStatus();
    return {...this.statusSnapshot};
  }

  async startDownload(): Promise<DictionaryDownloadStatus> {
    if (this.active !== null) {
      return {...this.statusSnapshot};
    }

    let manifestUrl: URL;
    try {
      manifestUrl = validateDictionaryManifestUrl(this.resolveManifestUrl());
    } catch (cause) {
      const failed: DictionaryDownloadStatus = {
        ...initialStatus(),
        state: 'failed',
        lastError: sanitizeErrorMessage(cause),
      };
      this.emitStatus(failed, true);
      return {...failed};
    }

    const current = await this.getStatus();
    if (current.state === 'ready') {
      const alreadyAtV3 = current.installedVersion === DICTIONARY_VERSION;
      const targetingSameLegacyV2 = current.installedVersion === LEGACY_DICTIONARY_VERSION
        && manifestUrl.pathname.includes(`/${LEGACY_DICTIONARY_VERSION}/`);
      if (alreadyAtV3 || targetingSameLegacyV2) {
        return current;
      }
    }

    await mkdir(this.rootDirectory, {recursive: true});
    let lock: FileLock;
    try {
      lock = await FileLock.acquire(path.join(this.rootDirectory, 'download.lock'), 'exclusive', true);
    } catch (cause) {
      const message = wouldBlock(cause)
        ? '另一个进程正在下载离线词库，请稍后重试'
        : sanitizeErrorMessage(cause);
      const failed: DictionaryDownloadStatus = {
        ...initialStatus(),
        state: 'failed',
        lastError: message,
      };
      this.emitStatus(failed, true);
      return {...failed};
    }

    const controller = new AbortController();
    const starting: DictionaryDownloadStatus = {
      state: 'downloading',
      source: null,
      installedVersion: current.installedVersion,
      upgradeAvailable: current.upgradeAvailable,
      progressPercent: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      processedShards: 0,
      totalShards: DEFAULT_TOTAL_SHARDS,
      installedBytes: current.installedBytes,
      lastError: null,
    };
    this.emitStatus(starting, true);

    const active: {controller: AbortController; task: Promise<void>} = {
      controller,
      task: Promise.resolve(),
    };
    active.task = this.runDownloadPipeline(manifestUrl, lock, controller.signal, active);
    this.active = active;
    return {...starting};
  }

  private async runDownloadPipeline(manifestUrl: URL, lock: FileLock, signal: AbortSignal, owner: ActiveDownload): Promise<void> {
    let stagingDirectory: string | null = null;
    let totalBytes = 0;
    let downloadedBytes = 0;
    let totalShards = DEFAULT_TOTAL_SHARDS;
    let processedShards = 0;

    try {
      const manifest = await this.fetchReleaseManifest(manifestUrl, signal);
      const targetVersion = manifest.version;
      totalBytes = manifest.archive.sizeBytes;
      totalShards = targetVersion === DICTIONARY_VERSION ? manifest.fileCount : DEFAULT_TOTAL_SHARDS;
      const archiveUrl = new URL(manifest.archive.path, manifestUrl);
      if (archiveUrl.origin !== manifestUrl.origin || archiveUrl.protocol !== manifestUrl.protocol) {
        throw new DictionarySafeError('词库压缩包地址与清单源不一致');
      }

      this.emitStatus({
        state: 'downloading',
        source: null,
        installedVersion: null,
        upgradeAvailable: false,
        progressPercent: 0,
        downloadedBytes: 0,
        totalBytes,
        processedShards: 0,
        totalShards,
        installedBytes: 0,
        lastError: null,
      }, true);

      stagingDirectory = await mkdtemp(path.join(this.rootDirectory, '.download-'));
      const archivePath = path.join(stagingDirectory, 'archive.tar.gz');
      const archiveDigest = await this.downloadArchive(archiveUrl, archivePath, manifest.archive.sizeBytes, signal, received => {
        downloadedBytes = received;
        const pct = totalBytes > 0 ? Math.min(70, Math.floor((received / totalBytes) * 70)) : 0;
        this.emitStatus({
          state: 'downloading',
          source: null,
          installedVersion: null,
          upgradeAvailable: false,
          progressPercent: pct,
          downloadedBytes: received,
          totalBytes,
          processedShards: 0,
          totalShards,
          installedBytes: 0,
          lastError: null,
        }, false);
      });

      if (signal.aborted) throw new DictionaryAbortError();
      this.emitStatus({
        state: 'verifying',
        source: null,
        installedVersion: null,
        upgradeAvailable: false,
        progressPercent: 72,
        downloadedBytes,
        totalBytes,
        processedShards: 0,
        totalShards,
        installedBytes: 0,
        lastError: null,
      }, true);

      if (archiveDigest.bytes !== manifest.archive.sizeBytes || archiveDigest.sha256 !== manifest.archive.sha256) {
        throw new DictionarySafeError('离线词库压缩包完整性校验失败，请重新下载');
      }

      if (signal.aborted) throw new DictionaryAbortError();
      this.emitStatus({
        state: 'extracting',
        source: null,
        installedVersion: null,
        upgradeAvailable: false,
        progressPercent: 75,
        downloadedBytes,
        totalBytes,
        processedShards: 0,
        totalShards,
        installedBytes: 0,
        lastError: null,
      }, true);

      const filesDirectory = path.join(stagingDirectory, 'files');
      const extracted = await extractTarGzArchive(archivePath, filesDirectory, {
        version: targetVersion,
        maxUncompressedBytes: manifest.uncompressedBytes,
        maxFileCount: Math.max(manifest.fileCount, MAX_ARCHIVE_FILE_COUNT),
        signal,
        onFileExtracted: name => {
          if (targetVersion === DICTIONARY_VERSION || /^[0-9a-f]{2}\.json$/u.test(name)) {
            processedShards = Math.min(totalShards, processedShards + 1);
          }
          const fileRatio = manifest.fileCount > 0 ? Math.min(1, extractedFileProgressCount(processedShards, totalShards)) : 0;
          const pct = Math.min(95, 75 + Math.floor(fileRatio * 20));
          this.emitStatus({
            state: 'extracting',
            source: null,
            installedVersion: null,
            upgradeAvailable: false,
            progressPercent: pct,
            downloadedBytes,
            totalBytes,
            processedShards,
            totalShards,
            installedBytes: 0,
            lastError: null,
          }, false);
        },
      });

      // Remove the downloaded archive immediately before verification/install to minimize peak disk usage.
      await rm(archivePath, {force: true});

      if (signal.aborted) throw new DictionaryAbortError();
      this.emitStatus({
        state: 'verifying',
        source: null,
        installedVersion: null,
        upgradeAvailable: false,
        progressPercent: 96,
        downloadedBytes,
        totalBytes,
        processedShards,
        totalShards,
        installedBytes: 0,
        lastError: null,
      }, true);

      const verified = await this.verifyExtractedFiles(targetVersion, filesDirectory, extracted, signal);
      totalShards = verified.totalShards;
      processedShards = totalShards;

      if (signal.aborted) throw new DictionaryAbortError();
      // Synchronously release any open readonly SQLite handle before atomic directory swap.
      closeDictionaryV3Handle(this.assets);
      const targetDirectory = targetVersion === DICTIONARY_VERSION
        ? this.v3DictionaryDirectory
        : this.legacyDictionaryDirectory;
      await this.atomicInstallDirectory(filesDirectory, targetDirectory);
      invalidateDictionaryCache(this.assets);

      if (targetVersion === DICTIONARY_VERSION) {
        await this.cleanupLegacyV2Directory();
      }
      this.lastInstalledVersion = targetVersion;
      const installedBytes = await computeSafeDirectoryBytes(targetDirectory);

      this.emitStatus({
        state: 'ready',
        source: 'local',
        installedVersion: targetVersion,
        upgradeAvailable: targetVersion === LEGACY_DICTIONARY_VERSION,
        progressPercent: 100,
        downloadedBytes,
        totalBytes,
        processedShards: totalShards,
        totalShards,
        installedBytes,
        lastError: null,
      }, true);
    } catch (cause) {
      if (isAbortError(cause, signal)) {
        const installed = await this.probeInstalledStatus();
        if (installed !== null) {
          this.emitStatus({
            state: 'ready',
            source: installed.source,
            installedVersion: installed.installedVersion,
            upgradeAvailable: installed.upgradeAvailable,
            progressPercent: 100,
            downloadedBytes: 0,
            totalBytes: 0,
            processedShards: installed.totalShards,
            totalShards: installed.totalShards,
            installedBytes: installed.installedBytes,
            lastError: null,
          }, true);
        } else {
          this.emitStatus({
            ...initialStatus(),
            state: 'cancelled',
          }, true);
        }
      } else {
        this.emitStatus({
          state: 'failed',
          source: null,
          installedVersion: null,
          upgradeAvailable: false,
          progressPercent: 0,
          downloadedBytes,
          totalBytes,
          processedShards,
          totalShards,
          installedBytes: 0,
          lastError: sanitizeErrorMessage(cause),
        }, true);
      }
    } finally {
      if (this.active === owner) this.active = null;
      if (stagingDirectory !== null) {
        await rm(stagingDirectory, {recursive: true, force: true}).catch(() => undefined);
      }
      await lock.close().catch(() => undefined);
    }
  }

  private async fetchReleaseManifest(manifestUrl: URL, signal: AbortSignal): Promise<DictionaryReleaseManifest> {
    const response = await requestStream(manifestUrl, MANIFEST_TIMEOUT_MS, signal);
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for await (const raw of response) {
        if (signal.aborted) {
          response.destroy(new DictionaryAbortError());
          throw new DictionaryAbortError();
        }
        const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        size += chunk.length;
        if (size > MAX_LATEST_MANIFEST_BYTES) {
          response.destroy();
          throw new DictionarySafeError('词库发布清单体积过大');
        }
        chunks.push(chunk);
      }
    } catch (cause) {
      if (isAbortError(cause, signal)) throw new DictionaryAbortError();
      throw formatHttpError(manifestUrl, cause);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch (cause) {
      throw new DictionarySafeError('词库发布清单 JSON 解析失败', {cause});
    }
    return decodeReleaseManifest(parsed);
  }

  private async downloadArchive(
    archiveUrl: URL,
    destinationPath: string,
    expectedSize: number,
    signal: AbortSignal,
    onProgress: (downloadedBytes: number) => void,
  ): Promise<{readonly bytes: number; readonly sha256: string}> {
    const response = await requestStream(archiveUrl, ARCHIVE_TIMEOUT_MS, signal);
    const digest = createHash('sha256');
    let output: FileHandle | null = null;
    let received = 0;

    try {
      output = await open(destinationPath, 'wx', 0o600);
      for await (const raw of response) {
        if (signal.aborted) {
          response.destroy(new DictionaryAbortError());
          throw new DictionaryAbortError();
        }
        const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        received += chunk.byteLength;
        if (received > expectedSize) {
          response.destroy();
          throw new DictionarySafeError('离线词库下载体积超出清单大小');
        }
        digest.update(chunk);
        let written = 0;
        while (written < chunk.byteLength) {
          if (signal.aborted) {
            response.destroy(new DictionaryAbortError());
            throw new DictionaryAbortError();
          }
          const {bytesWritten} = await output.write(chunk, written, chunk.byteLength - written);
          if (bytesWritten <= 0) throw new DictionarySafeError('本地词库文件写入中断');
          written += bytesWritten;
        }
        onProgress(received);
      }

      if (signal.aborted) throw new DictionaryAbortError();
      return {bytes: received, sha256: digest.digest('hex')};
    } catch (cause) {
      response.destroy();
      if (isAbortError(cause, signal)) throw new DictionaryAbortError();
      throw formatHttpError(archiveUrl, cause);
    } finally {
      response.destroy();
      if (output !== null) {
        await output.close().catch(() => undefined);
      }
    }
  }

  private async verifyExtractedFiles(
    version: SupportedDictionaryVersion,
    filesDirectory: string,
    extracted: ReadonlyMap<string, ExtractedFileRecord>,
    signal: AbortSignal,
  ): Promise<{readonly totalShards: number}> {
    if (!extracted.has('manifest.json')) {
      throw new DictionarySafeError('离线词库缺少 manifest.json');
    }
    if (!extracted.has('LICENSE.txt')) {
      throw new DictionarySafeError('离线词库缺少 LICENSE.txt');
    }
    const rawManifest = await readFile(path.join(filesDirectory, 'manifest.json'), 'utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawManifest);
    } catch (cause) {
      throw new DictionarySafeError('离线词库内部索引 JSON 损坏', {cause});
    }

    if (version === DICTIONARY_VERSION) {
      let manifest;
      try {
        manifest = decodeDictionaryV3Manifest(parsed);
      } catch (cause) {
        throw new DictionarySafeError('离线词库内部索引格式无效', {cause});
      }
      const requiredFiles = ['spell-lexicon.bin.gz', 'definitions.sqlite3', 'LICENSE.txt'] as const;
      for (const name of requiredFiles) {
        if (signal.aborted) throw new DictionaryAbortError();
        const record = extracted.get(name);
        if (!record) {
          throw new DictionarySafeError(`离线词库缺少必需文件（${name}）`);
        }
        const expected = manifest.files[name];
        if (record.bytes !== expected.bytes || record.sha256 !== expected.sha256) {
          throw new DictionarySafeError(`离线词库文件校验失败（${name}）`);
        }
      }
      if (signal.aborted) throw new DictionaryAbortError();
      try {
        verifyDictionaryV3SqliteMeta(path.join(filesDirectory, 'definitions.sqlite3'), {
          schemaVersion: manifest.definitions.schemaVersion,
          blockSize: manifest.definitions.blockSize,
          blockCount: manifest.definitions.blockCount,
          contentSha256: manifest.definitions.contentSha256,
        });
      } catch (cause) {
        throw new DictionarySafeError('离线词库 SQLite 元数据校验失败，文件可能已损坏', {cause});
      }
      return {totalShards: manifest.definitions.blockCount || 1};
    }

    const manifest = decodeInnerManifest(parsed);
    const requiredEntries: Array<[string, InnerManifestFile]> = [
      ...Object.entries(manifest.files).map(([key, file]): [string, InnerManifestFile] => [`${key}.json`, file]),
      ...(manifest.suggestions ? Object.entries(manifest.suggestions) : []),
    ];
    if (requiredEntries.length === 0) {
      throw new DictionarySafeError('离线词库分片列表为空');
    }

    let checked = 0;
    for (const [name, expected] of requiredEntries) {
      if (signal.aborted) throw new DictionaryAbortError();
      const record = extracted.get(name);
      if (!record) {
        throw new DictionarySafeError(`离线词库缺少必需分片（${name}）`);
      }
      if (record.bytes !== expected.bytes || record.sha256 !== expected.sha256) {
        throw new DictionarySafeError(`离线词库分片校验失败（${name}）`);
      }
      checked += 1;
      if (checked % 64 === 0) await yieldEventLoop();
    }
    return {totalShards: Object.keys(manifest.files).length || DEFAULT_TOTAL_SHARDS};
  }

  private async atomicInstallDirectory(stagedFilesDirectory: string, destination: string): Promise<void> {
    let exists = false;
    try {
      const info = await lstat(destination);
      if (info.isSymbolicLink()) {
        throw new DictionarySafeError('离线词库目标目录为符号链接，已拒绝覆盖');
      }
      exists = true;
    } catch (cause) {
      if (!(cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT')) {
        throw cause;
      }
    }

    if (!exists) {
      await rename(stagedFilesDirectory, destination);
      return;
    }

    const backup = path.join(this.rootDirectory, `.replacing-${randomUUID()}`);
    await rename(destination, backup);
    try {
      await rename(stagedFilesDirectory, destination);
    } catch (cause) {
      await rename(backup, destination).catch(() => undefined);
      throw cause;
    }
    await rm(backup, {recursive: true, force: true}).catch(() => undefined);
  }

  private async cleanupLegacyV2Directory(): Promise<void> {
    try {
      const info = await lstat(this.legacyDictionaryDirectory);
      if (info.isSymbolicLink() || !info.isDirectory()) return;
      // Ensure zero symlinks before deleting legacy directory.
      await computeSafeDirectoryBytes(this.legacyDictionaryDirectory);
      await rm(this.legacyDictionaryDirectory, {recursive: true, force: true});
    } catch {
      // Ignore missing or unremovable legacy directory; v3 is already active.
    }
  }

  async cancelDownload(): Promise<boolean> {
    const current = this.active;
    if (current === null) return false;
    current.controller.abort();
    await current.task.catch(() => undefined);
    return true;
  }

  async deleteAssets(): Promise<DictionaryDownloadStatus> {
    if (this.active !== null) {
      throw '离线词库正在下载中，请先中止后再删除';
    }
    await mkdir(this.rootDirectory, {recursive: true});
    let lock: FileLock;
    try {
      lock = await FileLock.acquire(path.join(this.rootDirectory, 'download.lock'), 'exclusive', true);
    } catch (cause) {
      if (wouldBlock(cause)) throw '离线词库正在下载或清理，请稍后重试';
      throw sanitizeErrorMessage(cause);
    }

    try {
      // Synchronously release any open readonly SQLite handle before deleting files.
      closeDictionaryV3Handle(this.assets);
      // Verify the entire root tree contains zero symlinks before deleting anything.
      await computeSafeDirectoryBytes(this.rootDirectory);
      for (const entry of await readdir(this.rootDirectory)) {
        if (entry === 'download.lock') continue;
        await rm(path.join(this.rootDirectory, entry), {recursive: true, force: true});
      }
      invalidateDictionaryCache(this.assets);
      this.lastInstalledVersion = null;
      this.statusSnapshot = initialStatus();
      const updated = await this.getStatus();
      this.emitStatus(updated, true);
      return updated;
    } catch (cause) {
      throw sanitizeErrorMessage(cause);
    } finally {
      await lock.close().catch(() => undefined);
    }
  }

  createShutdownDisposable(): AsyncDisposable {
    return {
      [Symbol.asyncDispose]: async () => {
        await this.cancelDownload();
        closeDictionaryV3Handle(this.assets);
      },
    };
  }
}

function extractedFileProgressCount(processedShards: number, totalShards: number): number {
  return totalShards > 0 ? processedShards / totalShards : 0;
}

export function getDictionaryStatus(manager: DictionaryManager): Promise<DictionaryDownloadStatus> {
  return manager.getStatus();
}

export function downloadDictionary(manager: DictionaryManager): Promise<DictionaryDownloadStatus> {
  return manager.startDownload();
}

export function cancelDictionaryDownload(manager: DictionaryManager): Promise<boolean> {
  return manager.cancelDownload();
}

export function deleteDictionaryAssets(manager: DictionaryManager): Promise<DictionaryDownloadStatus> {
  return manager.deleteAssets();
}
