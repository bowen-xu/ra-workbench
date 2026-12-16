// Port of Core content/stored_read.rs at Workbench c54f79601cc6bd5fb778b939535a4ef95dd32d70.
import {open, readFile, realpath, stat} from 'node:fs/promises';
import path from 'node:path';

type ReadFailure = {readonly kind: 'io'; readonly cause: unknown}
  | {readonly kind: 'missing_file' | 'unsafe_path'};

export class StoredObjectReadError extends Error {
  readonly kind: ReadFailure['kind'];

  constructor(failure: ReadFailure) {
    const message = failure.kind === 'io'
      ? (failure.cause instanceof Error ? failure.cause.message : 'stored object I/O error')
      : failure.kind === 'missing_file' ? 'stored object file is missing' : 'unsafe stored object path';
    super(message, failure.kind === 'io' ? {cause: failure.cause} : undefined);
    this.name = 'StoredObjectReadError';
    this.kind = failure.kind;
  }
}

function hasForbiddenComponent(relativePath: string): boolean {
  const components = relativePath.split(path.sep === '\\' ? /[\\/]/u : '/');
  return path.isAbsolute(relativePath) || path.parse(relativePath).root !== ''
    || components.includes('..');
}

function isWithinRoot(canonicalRoot: string, canonicalPath: string): boolean {
  const relative = path.relative(canonicalRoot, canonicalPath);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Internal Core object location; the caller retains its content-read guard. */
export class StoredObjectRead {
  #canonicalPath: string | undefined;

  private constructor(canonicalPath: string) {
    this.#canonicalPath = canonicalPath;
  }

  /** Resolve while the caller owns its original database and content-read guards. */
  static async resolve(contentDirectory: string, relativePath: string): Promise<StoredObjectRead> {
    if (hasForbiddenComponent(relativePath)) throw new StoredObjectReadError({kind: 'unsafe_path'});

    let canonicalRoot: string;
    try {
      canonicalRoot = await realpath(contentDirectory);
    } catch (cause) {
      throw new StoredObjectReadError({kind: 'io', cause});
    }

    let canonicalPath: string;
    try {
      canonicalPath = await realpath(path.join(contentDirectory, relativePath));
    } catch (cause) {
      if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT') {
        throw new StoredObjectReadError({kind: 'missing_file'});
      }
      throw new StoredObjectReadError({kind: 'io', cause});
    }
    if (!isWithinRoot(canonicalRoot, canonicalPath)) {
      throw new StoredObjectReadError({kind: 'unsafe_path'});
    }
    // Rust Path::is_file returns false for metadata errors as well as directories.
    const regularFile = await stat(canonicalPath).then(metadata => metadata.isFile(), () => false);
    if (!regularFile) throw new StoredObjectReadError({kind: 'unsafe_path'});
    return new StoredObjectRead(canonicalPath);
  }

  /** Reads up to `byteLength` leading bytes without consuming the read handle. */
  async readPrefix(byteLength: number): Promise<Buffer> {
    const canonicalPath = this.#canonicalPath;
    if (canonicalPath === undefined) throw new Error('STORED_OBJECT_READ_ALREADY_CONSUMED');
    if (byteLength <= 0) return Buffer.alloc(0);
    await using handle = await open(canonicalPath, 'r');
    const buffer = Buffer.alloc(byteLength);
    const {bytesRead} = await handle.read(buffer, 0, byteLength, 0);
    return buffer.subarray(0, bytesRead);
  }

  /** Call after releasing the database guard. Late I/O errors remain native I/O errors. */
  async read(): Promise<Buffer> {
    return readFile(this.#takePath());
  }

  /** Compatibility for the original internal attachment-path adapter only. */
  intoLegacyPath(): string {
    return this.#takePath();
  }

  #takePath(): string {
    const canonicalPath = this.#canonicalPath;
    if (canonicalPath === undefined) throw new Error('STORED_OBJECT_READ_ALREADY_CONSUMED');
    this.#canonicalPath = undefined;
    return canonicalPath;
  }
}
