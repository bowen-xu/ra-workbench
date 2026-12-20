import {randomUUID} from 'node:crypto';
import {open, rename, stat, unlink} from 'node:fs/promises';
import path from 'node:path';
import {crc32, inflateRawSync} from 'node:zlib';
import {ZipFile} from 'yazl';
import {ParticipantError} from './index.mts';
import {validateRelative} from './core-workspace.mts';

export interface ZipEntry {
  readonly relativePath: string;
  readonly bytes: Uint8Array;
}

export interface ZipSourceEntry {
  readonly sourcePath: string;
  readonly archivePath: string;
}

const MAX_ZIP_FILES = 10_000;
const MAX_ZIP_TOTAL_BYTES = 512 * 1024 * 1024;
const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;

function findEocd(buf: Buffer): number {
  const minOffset = Math.max(0, buf.byteLength - 65_557);
  for (let i = buf.byteLength - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === EOCD_SIG) return i;
  }
  throw new ParticipantError('invalid_input', 'ZIP 归档缺少结束目录头。');
}

/** Pure, bounded ZIP archive reader (STORE + DEFLATE) rejecting symlinks,
 * encrypted entries, path traversal, and oversized extractions. */
export function readBoundedZip(buf: Buffer, maxFiles = MAX_ZIP_FILES, maxTotalBytes = MAX_ZIP_TOTAL_BYTES): readonly ZipEntry[] {
  if (buf.byteLength < 22) throw new ParticipantError('invalid_input', 'ZIP 归档格式无效。');
  const eocd = findEocd(buf);
  const entryCount = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset + cdSize > eocd) throw new ParticipantError('invalid_input', 'ZIP 中央目录越界。');
  if (entryCount > maxFiles) throw new ParticipantError('file_too_large', 'ZIP 文件数量超过上限。');

  const rawEntries: {readonly name: string; readonly method: number; readonly compSize: number; readonly uncompSize: number; readonly crc32: number; readonly localOffset: number}[] = [];
  let cursor = cdOffset;
  let totalUncomp = 0;
  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > cdOffset + cdSize || buf.readUInt32LE(cursor) !== CEN_SIG) {
      throw new ParticipantError('invalid_input', 'ZIP 中央目录项损坏。');
    }
    const flags = buf.readUInt16LE(cursor + 8);
    if ((flags & 0x01) !== 0) throw new ParticipantError('invalid_input', '不支持加密的 ZIP 归档。');
    const method = buf.readUInt16LE(cursor + 10);
    const crc32 = buf.readUInt32LE(cursor + 16);
    const compSize = buf.readUInt32LE(cursor + 20);
    const uncompSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const extAttr = buf.readUInt32LE(cursor + 38);
    const localOffset = buf.readUInt32LE(cursor + 42);
    const name = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;
    if (((extAttr >>> 16) & 0o170000) === 0o120000) {
      throw new ParticipantError('unsafe_path', 'ZIP 归档不允许包含符号链接。');
    }
    if (name.endsWith('/')) continue;
    const normalized = name.replaceAll('\\', '/');
    if (normalized.split('/').some(seg => seg === '__MACOSX' || seg === '.DS_Store' || seg.toLowerCase() === '.git')) continue;
    if (method !== 0 && method !== 8) throw new ParticipantError('invalid_input', `不支持的 ZIP 压缩方式：${method}`);
    totalUncomp += uncompSize;
    if (totalUncomp > maxTotalBytes) throw new ParticipantError('file_too_large', 'ZIP 解压后大小超过上限。');
    rawEntries.push({name: normalized, method, compSize, uncompSize, crc32, localOffset});
  }

  // Strip common top-level wrapper folder when every file shares one directory prefix.
  const firstSegments = new Set(rawEntries.map(e => e.name.includes('/') ? e.name.slice(0, e.name.indexOf('/')) : ''));
  const stripPrefix = rawEntries.length > 0 && firstSegments.size === 1 && ![...firstSegments][0]!.includes('.') && [...firstSegments][0]! !== ''
    ? `${[...firstSegments][0]!}/` : '';

  const seen = new Set<string>();
  const seenFolded = new Map<string, string>();
  const result: ZipEntry[] = [];
  for (const entry of rawEntries) {
    const rel = validateRelative(stripPrefix !== '' && entry.name.startsWith(stripPrefix) ? entry.name.slice(stripPrefix.length) : entry.name);
    if (seen.has(rel)) throw new ParticipantError('invalid_input', `ZIP 中存在重复路径：${rel}`);
    const folded = rel.toLowerCase();
    const existing = seenFolded.get(folded);
    if (existing !== undefined) {
      throw new ParticipantError('invalid_input', `ZIP 中存在大小写冲突路径：${existing} 与 ${rel}`);
    }
    seen.add(rel);
    seenFolded.set(folded, rel);
    if (entry.localOffset + 30 > buf.byteLength || buf.readUInt32LE(entry.localOffset) !== LOC_SIG) {
      throw new ParticipantError('invalid_input', 'ZIP 本地文件头损坏。');
    }
    const locNameLen = buf.readUInt16LE(entry.localOffset + 26);
    const locExtraLen = buf.readUInt16LE(entry.localOffset + 28);
    const dataStart = entry.localOffset + 30 + locNameLen + locExtraLen;
    if (dataStart + entry.compSize > buf.byteLength) throw new ParticipantError('invalid_input', 'ZIP 数据区越界。');
    const slice = buf.subarray(dataStart, dataStart + entry.compSize);
    const bytes = entry.method === 0 ? new Uint8Array(slice) : new Uint8Array(inflateRawSync(slice, {maxOutputLength: entry.uncompSize + 64}));
    if (bytes.byteLength !== entry.uncompSize || crc32(bytes) !== entry.crc32) throw new ParticipantError('invalid_input', 'ZIP 归档条目校验失败。');
    result.push({relativePath: rel, bytes});
  }
  return result;
}

/** Streams workspace files into a real `.zip` archive through an isolated,
 * synced temporary file and renames it atomically to `destinationPath`. */
export async function writeBoundedZipAtomically(
  destinationPath: string,
  entries: readonly ZipSourceEntry[],
): Promise<{readonly fileCount: number; readonly byteSize: number}> {
  const parent = path.dirname(destinationPath);
  const parentInfo = await stat(parent).catch(() => undefined);
  if (parentInfo === undefined || !parentInfo.isDirectory()) {
    throw new ParticipantError('invalid_input', '目标导出上级目录不存在。');
  }
  const temp = path.join(parent, `.ra-tmp-${randomUUID()}`);
  try {
    const zipfile = new ZipFile();
    for (const entry of entries) {
      zipfile.addFile(entry.sourcePath, entry.archivePath, {compress: true});
    }
    zipfile.end();
    {
      await using handle = await open(temp, 'wx', 0o644);
      for await (const rawChunk of zipfile.outputStream) {
        const buf = Buffer.isBuffer(rawChunk)
          ? rawChunk
          : typeof rawChunk === 'string'
            ? Buffer.from(rawChunk)
            : Buffer.from(rawChunk);
        let offset = 0;
        while (offset < buf.byteLength) {
          const {bytesWritten} = await handle.write(buf, offset, buf.byteLength - offset);
          offset += bytesWritten;
        }
      }
      await handle.sync();
    }
    const info = await stat(temp);
    await rename(temp, destinationPath);
    return {fileCount: entries.length, byteSize: info.size};
  } catch (cause) {
    await unlink(temp).catch(() => undefined);
    if (cause instanceof ParticipantError) throw cause;
    throw new ParticipantError('storage_error', `ZIP 归档写出失败：${cause instanceof Error ? cause.message : String(cause)}`);
  }
}
