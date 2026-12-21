// Verified PNG image storage for Agent submissions.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, realpath, rename, unlink, writeFile, access } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import type { Connection } from '../storage/connection.mts';
import type { AppStore } from '../storage/app-store.mts';
import { assertContentAccess, type ContentAccessToken } from '../storage/content-access.mts';
import { Directory, readBoundedFile as readBounded } from '../agent/instructions/directory.mts';
import { AiError } from './error.mts';
import { text, integer, optionalText, type SqlRow } from './sql-values.mts';

function storageDatabaseError(cause: unknown): AiError {
  if (!(cause instanceof Error))
    throw cause;
  return AiError.fromDatabase(cause);
}

export class ReadingSupportError extends Error {
  constructor(readonly error: AiError) {
    super(error.message);
  }
  intoAiError(): AiError {
    return this.error;
  }
}
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

export interface StoredImageBytes {
  mimeType: string;
  bytes: Buffer;
}

export interface ImageMetadata {
  mimeType: string;
  byteSize: bigint;
}

/** Submission images inside an open transaction (lock L3). The caller took the
 * content lock (L1) before the connection and passes its proof; this class
 * never waits for `contentIo` itself. */
export class StoredSubmissionImages {
  constructor(private readonly db: Connection, private readonly store: AppStore, private readonly content: ContentAccessToken) { }
  async save(dataUrl: string): Promise<string> {
    if (!dataUrl.startsWith('data:image/png;base64,')) {
      throw new ReadingSupportError(new AiError('InvalidInput', '图片截图必须是 PNG data URL'));
    }
    const encoded = dataUrl.slice('data:image/png;base64,'.length);
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(encoded)) {
      throw new ReadingSupportError(new AiError('InvalidInput', '图片截图不是有效的 base64'));
    }
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.length > MAX_IMAGE_BYTES) {
      throw new ReadingSupportError(new AiError('InvalidInput', '单张图片截图超过 20 MiB'));
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const relativePath = `ai-reading-images/${sha256.slice(0, 2)}/${sha256.slice(2, 4)}/${sha256}.png`;
    try {
      assertContentAccess(this.content);
      const path = join(this.store.contentDirectory(), relativePath);
      let exists = true;
      try {
        await access(path);
      } catch {
        exists = false;
      }
      if (!exists) {
        await mkdir(dirname(path), { recursive: true });
        // Atomic temp -> rename: a shared content proof excludes only GC.
        const temporary = `${path}.tmp-${randomUUID()}`;
        try {
          await writeFile(temporary, bytes, { mode: 0o600 });
          await rename(temporary, path);
        } catch (cause) {
          await unlink(temporary).catch(() => undefined);
          throw cause;
        }
      }
    } catch (cause) {
      throw new ReadingSupportError(cause instanceof AiError ? cause : new AiError('TemporaryUnavailable'));
    }
    try {
      await this.db.run("insert into content_objects (sha256, relative_path, mime_type, byte_size, created_at)\n             values (?1, ?2, 'image/png', ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))\n             on conflict(sha256) do nothing", [sha256, relativePath, BigInt(bytes.length)]);
    } catch (cause) {
      throw new ReadingSupportError(storageDatabaseError(cause));
    }
    return sha256;
  }
  async read(hash: string): Promise<StoredImageBytes> {
    let row;
    try {
      row = await this.db.get('select relative_path,mime_type,byte_size from content_objects where sha256=?1', [hash]) as SqlRow | undefined;
    } catch (cause) {
      throw new ReadingSupportError(storageDatabaseError(cause));
    }
    try {
      assertContentAccess(this.content);
    } catch {
      throw new ReadingSupportError(new AiError('TemporaryUnavailable'));
    }
    return {
      mimeType: 'image/png',
      bytes: await readVerifiedImage(this.store.contentDirectory(), hash, row ? optionalText(row, 'relative_path') : null, row ? optionalText(row, 'mime_type') : null, row?.byte_size == null ? null : integer(row, 'byte_size')),
    };
  }
}

export async function imageMetadata(db: Connection, hash: string): Promise<ImageMetadata> {
  try {
    const row = await db.get('select mime_type,byte_size from content_objects where sha256=?1', [hash]) as SqlRow | undefined;
    if (!row)
      throw new AiError('TemporaryUnavailable');
    return { mimeType: text(row, 'mime_type'), byteSize: integer(row, 'byte_size') };
  } catch (cause) {
    throw new ReadingSupportError(cause instanceof AiError ? cause : storageDatabaseError(cause));
  }
}

function invalidImage(): AiError {
  return new AiError('InvalidInput', '上下文图片缓存缺失或损坏；请重新准备上下文');
}

export async function readVerifiedImage(root: string, hash: string, relative: string | null, mime: string | null, size: bigint | null): Promise<Buffer> {
  if (!/^[0-9a-f]{64}$/u.test(hash))
    throw invalidImage();
  const expected = `ai-reading-images/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash}.png`;
  if (size === null || size <= 0n || size > BigInt(MAX_IMAGE_BYTES) || relative !== expected || mime !== 'image/png') {
    throw invalidImage();
  }
  const directories: Directory[] = [];
  try {
    let directory = await Directory.root(await realpath(root));
    directories.push(directory);
    for (const part of ['ai-reading-images', hash.slice(0, 2), hash.slice(2, 4)]) {
      directory = await directory.child(part);
      directories.push(directory);
    }
    await using file = await directory.configFile(`${hash}.png`);
    if (!file || BigInt((await file.stat({ bigint: true })).size) !== size) {
      throw invalidImage();
    }
    const bytes = await readBounded(file, Number(size + 1n));
    if (BigInt(bytes.length) !== size || createHash('sha256').update(bytes).digest('hex') !== hash || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
      throw invalidImage();
    }
    return bytes;
  } catch {
    throw invalidImage();
  } finally {
    for (const directory of directories.reverse()) {
      await directory[Symbol.asyncDispose]();
    }
  }
}
