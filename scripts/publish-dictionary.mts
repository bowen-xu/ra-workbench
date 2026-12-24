import {createHash} from 'node:crypto';
import {createWriteStream, existsSync} from 'node:fs';
import {lstat, mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createGzip} from 'node:zlib';
import {ECDICT_REF, prepareDictionary} from './prepare-dictionary.mts';
import {SUGGESTION_RANKING_POLICY, SUGGESTION_SCHEMA} from './dictionary-suggestions.mts';

const WORKBENCH_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXPECTED_CORPUS = 'stardict-with-base-fallback-v1';
const LICENSE_SHA256 = 'f8552dd246f61a4e064569eae6194a01c6b3d63b03bf27c6ca863593c549ed0f';

export type DictionaryPackageVersion = 'ecdict-v2' | 'ecdict-v3';

export interface PublishedDictionaryManifest {
  readonly schemaVersion: 1;
  readonly version: DictionaryPackageVersion;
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

export interface PublishDictionaryOptions {
  readonly version?: DictionaryPackageVersion;
  readonly sourceDirectory?: string;
  readonly outputDirectory?: string;
  readonly prepareIfMissing?: boolean;
  readonly archiveFileName?: string;
}

interface RawManifest {
  readonly format?: unknown;
  readonly version?: unknown;
  readonly corpus?: unknown;
  readonly schema?: unknown;
  readonly ref?: unknown;
  readonly entryCount?: unknown;
  readonly files?: Record<string, {readonly bytes?: unknown; readonly sha256?: unknown}>;
  readonly suggestions?: {
    readonly schema?: unknown;
    readonly rankingPolicy?: unknown;
    readonly files?: Record<string, {readonly bytes?: unknown; readonly sha256?: unknown}>;
  };
}

const V3_REQUIRED_FILES = ['spell-lexicon.bin.gz', 'definitions.sqlite3', 'LICENSE.txt'] as const;

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function encodeOctal(value: number, width: number): string {
  const octal = value.toString(8);
  if (octal.length > width - 1) throw new Error(`TAR_OCTAL_OVERFLOW: ${value}`);
  return `${octal.padStart(width - 1, '0')}\0`;
}

/** Deterministic POSIX USTAR 512-byte header for a flat regular file entry. */
export function buildUstarHeader(name: string, size: number): Buffer {
  if (!name || name.includes('/') || name.includes('\\') || name.includes('\0')) {
    throw new Error(`TAR_INVALID_ENTRY_NAME: ${name}`);
  }
  const nameBytes = Buffer.from(name, 'utf8');
  if (nameBytes.length > 100) throw new Error(`TAR_ENTRY_NAME_TOO_LONG: ${name}`);
  if (!Number.isSafeInteger(size) || size < 0) throw new Error(`TAR_INVALID_SIZE: ${size}`);

  const header = Buffer.alloc(512, 0);
  nameBytes.copy(header, 0);
  header.write('0000644\0', 100, 'ascii');
  header.write('0000000\0', 108, 'ascii');
  header.write('0000000\0', 116, 'ascii');
  header.write(encodeOctal(size, 12), 124, 'ascii');
  header.write('00000000000\0', 136, 'ascii');
  // Checksum placeholder: 8 ASCII spaces.
  header.fill(0x20, 148, 156);
  // Regular file ('0').
  header[156] = 0x30;
  // USTAR magic + version.
  header.write('ustar\0', 257, 'ascii');
  header.write('00', 263, 'ascii');

  let checksum = 0;
  for (let i = 0; i < 512; i += 1) checksum += header[i]!;
  const checksumText = `${checksum.toString(8).padStart(6, '0')}\0 `;
  header.write(checksumText, 148, 'ascii');
  return header;
}

async function writeChunk(stream: NodeJS.WritableStream, chunk: Buffer): Promise<void> {
  if (stream.write(chunk)) return;
  await new Promise<void>((resolve, reject) => {
    const onDrain = () => { cleanup(); resolve(); };
    const onError = (cause: Error) => { cleanup(); reject(cause); };
    const cleanup = () => {
      stream.off('drain', onDrain);
      stream.off('error', onError);
    };
    stream.once('drain', onDrain);
    stream.once('error', onError);
  });
}

interface VerifiedSource {
  readonly version: DictionaryPackageVersion;
  readonly manifest: {
    readonly corpus: string;
    readonly ref: string;
    readonly entryCount: number;
  };
  readonly files: readonly {readonly name: string; readonly fullPath: string; readonly bytes: number}[];
  readonly uncompressedBytes: number;
}

function isValidFileEntry(entry: unknown): entry is {readonly bytes: number; readonly sha256: string} {
  if (!entry || typeof entry !== 'object') return false;
  const candidate = entry as {readonly bytes?: unknown; readonly sha256?: unknown};
  return typeof candidate.bytes === 'number'
    && Number.isSafeInteger(candidate.bytes)
    && candidate.bytes > 0
    && typeof candidate.sha256 === 'string'
    && /^[0-9a-f]{64}$/u.test(candidate.sha256);
}

async function verifySourceFilesV2(sourceDirectory: string, manifestPath: string, manifestBytes: Buffer, manifest: RawManifest): Promise<VerifiedSource> {
  if (
    !manifest || typeof manifest !== 'object'
    || manifest.format !== 1
    || manifest.schema !== 'entry-tuples-v1'
    || typeof manifest.corpus !== 'string' || manifest.corpus.length === 0
    || typeof manifest.ref !== 'string' || manifest.ref.length === 0
    || typeof manifest.entryCount !== 'number' || !Number.isSafeInteger(manifest.entryCount) || manifest.entryCount < 1
    || !manifest.files || typeof manifest.files !== 'object'
  ) {
    throw new Error('DICTIONARY_PUBLISH_MANIFEST_SCHEMA_INVALID');
  }

  const expectedEntries: Array<[string, {readonly bytes: number; readonly sha256: string}]> = [];
  for (const [key, entry] of Object.entries(manifest.files)) {
    if (!/^[0-9a-f]{2}$/u.test(key) || !isValidFileEntry(entry)) {
      throw new Error(`DICTIONARY_PUBLISH_SHARD_ENTRY_INVALID: ${key}`);
    }
    expectedEntries.push([`${key}.json`, {bytes: entry.bytes, sha256: entry.sha256}]);
  }
  if (manifest.suggestions !== undefined) {
    if (
      manifest.suggestions.schema !== SUGGESTION_SCHEMA
      || manifest.suggestions.rankingPolicy !== SUGGESTION_RANKING_POLICY
      || !manifest.suggestions.files || typeof manifest.suggestions.files !== 'object'
    ) {
      throw new Error('DICTIONARY_PUBLISH_SUGGESTIONS_INVALID');
    }
    for (const [name, entry] of Object.entries(manifest.suggestions.files)) {
      if (!/^spelling-(0[3-9]|[12][0-9]|3[0-2])\.json$/u.test(name) || !isValidFileEntry(entry)) {
        throw new Error(`DICTIONARY_PUBLISH_SPELLING_ENTRY_INVALID: ${name}`);
      }
      expectedEntries.push([name, {bytes: entry.bytes, sha256: entry.sha256}]);
    }
  }

  const verifiedFiles: Array<{readonly name: string; readonly fullPath: string; readonly bytes: number}> = [
    {name: 'manifest.json', fullPath: manifestPath, bytes: manifestBytes.byteLength},
  ];
  let uncompressedBytes = manifestBytes.byteLength;

  const licensePath = path.join(sourceDirectory, 'LICENSE.txt');
  const licenseInfo = await lstat(licensePath);
  if (!licenseInfo.isFile()) throw new Error('DICTIONARY_PUBLISH_LICENSE_INVALID');
  const licenseBytes = await readFile(licensePath);
  if (manifest.ref === ECDICT_REF && manifest.corpus === EXPECTED_CORPUS && sha256Hex(licenseBytes) !== LICENSE_SHA256) {
    throw new Error('DICTIONARY_PUBLISH_LICENSE_CHECKSUM_MISMATCH');
  }
  verifiedFiles.push({name: 'LICENSE.txt', fullPath: licensePath, bytes: licenseBytes.byteLength});
  uncompressedBytes += licenseBytes.byteLength;

  for (const [name, expected] of expectedEntries) {
    const fullPath = path.join(sourceDirectory, name);
    const info = await lstat(fullPath);
    if (!info.isFile()) throw new Error(`DICTIONARY_PUBLISH_NOT_A_FILE: ${name}`);
    const content = await readFile(fullPath);
    if (content.byteLength !== expected.bytes || sha256Hex(content) !== expected.sha256) {
      throw new Error(`DICTIONARY_PUBLISH_CHECKSUM_MISMATCH: ${name}`);
    }
    verifiedFiles.push({name, fullPath, bytes: content.byteLength});
    uncompressedBytes += content.byteLength;
  }

  verifiedFiles.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
  return {
    version: 'ecdict-v2',
    manifest: {corpus: manifest.corpus, ref: manifest.ref, entryCount: manifest.entryCount},
    files: verifiedFiles,
    uncompressedBytes,
  };
}

async function verifySourceFilesV3(sourceDirectory: string, manifestPath: string, manifestBytes: Buffer, manifest: RawManifest): Promise<VerifiedSource> {
  if (
    !manifest || typeof manifest !== 'object'
    || manifest.format !== 3
    || manifest.version !== 'ecdict-v3'
    || manifest.schema !== 'hybrid-sqlite-frontcoding-v3'
    || typeof manifest.corpus !== 'string' || manifest.corpus.length === 0
    || typeof manifest.ref !== 'string' || manifest.ref.length === 0
    || typeof manifest.entryCount !== 'number' || !Number.isSafeInteger(manifest.entryCount) || manifest.entryCount < 1
    || !manifest.files || typeof manifest.files !== 'object'
  ) {
    throw new Error('DICTIONARY_PUBLISH_MANIFEST_SCHEMA_INVALID');
  }

  const allowedSet = new Set<string>(V3_REQUIRED_FILES);
  const fileEntries = Object.entries(manifest.files);
  for (const [name] of fileEntries) {
    if (!allowedSet.has(name)) {
      throw new Error(`DICTIONARY_PUBLISH_UNEXPECTED_FILE: ${name}`);
    }
  }
  for (const requiredName of V3_REQUIRED_FILES) {
    if (!isValidFileEntry(manifest.files[requiredName])) {
      throw new Error(`DICTIONARY_PUBLISH_FILE_ENTRY_INVALID: ${requiredName}`);
    }
  }

  const verifiedFiles: Array<{readonly name: string; readonly fullPath: string; readonly bytes: number}> = [
    {name: 'manifest.json', fullPath: manifestPath, bytes: manifestBytes.byteLength},
  ];
  let uncompressedBytes = manifestBytes.byteLength;

  for (const name of V3_REQUIRED_FILES) {
    const expected = manifest.files[name] as {readonly bytes: number; readonly sha256: string};
    const fullPath = path.join(sourceDirectory, name);
    const info = await lstat(fullPath);
    if (!info.isFile()) throw new Error(`DICTIONARY_PUBLISH_NOT_A_FILE: ${name}`);
    const content = await readFile(fullPath);
    const actualSha256 = sha256Hex(content);
    if (content.byteLength !== expected.bytes || actualSha256 !== expected.sha256) {
      throw new Error(`DICTIONARY_PUBLISH_CHECKSUM_MISMATCH: ${name}`);
    }
    if (name === 'LICENSE.txt' && manifest.ref === ECDICT_REF && manifest.corpus === EXPECTED_CORPUS && actualSha256 !== LICENSE_SHA256) {
      throw new Error('DICTIONARY_PUBLISH_LICENSE_CHECKSUM_MISMATCH');
    }
    verifiedFiles.push({name, fullPath, bytes: content.byteLength});
    uncompressedBytes += content.byteLength;
  }

  verifiedFiles.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
  return {
    version: 'ecdict-v3',
    manifest: {corpus: manifest.corpus, ref: manifest.ref, entryCount: manifest.entryCount},
    files: verifiedFiles,
    uncompressedBytes,
  };
}

async function verifySourceFiles(sourceDirectory: string, expectedVersion?: DictionaryPackageVersion): Promise<VerifiedSource> {
  const manifestPath = path.join(sourceDirectory, 'manifest.json');
  const manifestStat = await lstat(manifestPath);
  if (!manifestStat.isFile()) throw new Error('DICTIONARY_PUBLISH_MANIFEST_INVALID');
  const manifestBytes = await readFile(manifestPath);
  const manifest = JSON.parse(manifestBytes.toString('utf8')) as RawManifest;
  const resolvedVersion: DictionaryPackageVersion = expectedVersion ?? (manifest?.format === 1 ? 'ecdict-v2' : 'ecdict-v3');
  return resolvedVersion === 'ecdict-v2'
    ? verifySourceFilesV2(sourceDirectory, manifestPath, manifestBytes, manifest)
    : verifySourceFilesV3(sourceDirectory, manifestPath, manifestBytes, manifest);
}

export function defaultPublishOutputDirectory(
  environment: NodeJS.ProcessEnv = process.env,
  version: DictionaryPackageVersion = 'ecdict-v3',
): string {
  if (environment.RESEARCH_ASSISTANT_RELEASE_DIRECTORY) {
    return path.resolve(environment.RESEARCH_ASSISTANT_RELEASE_DIRECTORY, 'dictionary', version);
  }
  const coordinatorDist = path.resolve(WORKBENCH_ROOT, '../dist');
  if (existsSync(coordinatorDist)) {
    return path.join(coordinatorDist, 'dictionary', version);
  }
  return path.join(WORKBENCH_ROOT, 'dist', 'dictionary', version);
}

export async function publishDictionaryPackage(options: PublishDictionaryOptions = {}): Promise<PublishedDictionaryManifest> {
  const requestedVersion = options.version;
  const initialVersion: DictionaryPackageVersion = requestedVersion ?? 'ecdict-v3';
  const sourceDirectory = path.resolve(
    options.sourceDirectory ?? path.join(WORKBENCH_ROOT, 'apps/web/public/dictionary', initialVersion),
  );

  let verified: VerifiedSource;
  try {
    verified = await verifySourceFiles(sourceDirectory, requestedVersion);
  } catch (cause) {
    if (options.prepareIfMissing === false || options.sourceDirectory !== undefined) throw cause;
    if (initialVersion === 'ecdict-v2') {
      await prepareDictionary();
    } else {
      const module = await import('./prepare-dictionary-v3.mts') as {prepareDictionaryV3?: () => Promise<unknown>};
      if (typeof module.prepareDictionaryV3 !== 'function') {
        throw new Error('DICTIONARY_PUBLISH_PREPARE_V3_UNAVAILABLE');
      }
      await module.prepareDictionaryV3();
    }
    verified = await verifySourceFiles(sourceDirectory, initialVersion);
  }

  const resolvedVersion = verified.version;
  const outputDirectory = path.resolve(options.outputDirectory ?? defaultPublishOutputDirectory(process.env, resolvedVersion));
  const archiveFileName = options.archiveFileName ?? `${resolvedVersion}.tar.gz`;

  await mkdir(outputDirectory, {recursive: true});
  const archiveDestination = path.join(outputDirectory, archiveFileName);
  const temporaryArchive = path.join(outputDirectory, `.${archiveFileName}.${process.pid}.tmp`);
  const manifestDestination = path.join(outputDirectory, 'latest.json');
  const temporaryManifest = path.join(outputDirectory, `.latest.json.${process.pid}.tmp`);

  try {
    const gzip = createGzip({level: 6});
    const output = createWriteStream(temporaryArchive, {mode: 0o644});
    const digest = createHash('sha256');
    let compressedBytes = 0;

    const finished = new Promise<void>((resolve, reject) => {
      gzip.on('data', (chunk: Buffer) => {
        compressedBytes += chunk.byteLength;
        digest.update(chunk);
        if (!output.write(chunk)) {
          gzip.pause();
          output.once('drain', () => gzip.resume());
        }
      });
      gzip.once('error', reject);
      output.once('error', reject);
      gzip.once('end', () => output.end());
      output.once('finish', () => resolve());
    });

    const zeroPad = Buffer.alloc(512, 0);
    for (const file of verified.files) {
      const content = await readFile(file.fullPath);
      await writeChunk(gzip, buildUstarHeader(file.name, content.byteLength));
      await writeChunk(gzip, content);
      const remainder = content.byteLength % 512;
      if (remainder !== 0) {
        await writeChunk(gzip, zeroPad.subarray(0, 512 - remainder));
      }
    }
    // POSIX tar end-of-archive marker: two 512-byte zero blocks.
    await writeChunk(gzip, Buffer.alloc(1024, 0));
    gzip.end();
    await finished;

    const published: PublishedDictionaryManifest = {
      schemaVersion: 1,
      version: resolvedVersion,
      corpus: verified.manifest.corpus,
      ref: verified.manifest.ref,
      entryCount: verified.manifest.entryCount,
      fileCount: verified.files.length,
      uncompressedBytes: verified.uncompressedBytes,
      archive: {
        path: archiveFileName,
        sizeBytes: compressedBytes,
        sha256: digest.digest('hex'),
      },
    };

    await rename(temporaryArchive, archiveDestination);
    await writeFile(temporaryManifest, `${JSON.stringify(published, null, 2)}\n`, {mode: 0o644});
    await rename(temporaryManifest, manifestDestination);
    return published;
  } finally {
    await rm(temporaryArchive, {force: true}).catch(() => undefined);
    await rm(temporaryManifest, {force: true}).catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let outputDirectory: string | undefined;
  let sourceDirectory: string | undefined;
  let version: DictionaryPackageVersion | undefined;
  for (let i = 2; i < process.argv.length; i += 1) {
    const arg = process.argv[i];
    if (arg === '--out' && process.argv[i + 1]) { outputDirectory = process.argv[++i]; }
    else if (arg === '--source' && process.argv[i + 1]) { sourceDirectory = process.argv[++i]; }
    else if (arg === '--version' && process.argv[i + 1]) {
      const value = process.argv[++i];
      if (value !== 'ecdict-v2' && value !== 'ecdict-v3') {
        throw new Error(`DICTIONARY_PUBLISH_VERSION_INVALID: ${value}`);
      }
      version = value;
    }
    else { throw new Error(`DICTIONARY_PUBLISH_ARGUMENT_INVALID: ${arg}`); }
  }
  try {
    const manifest = await publishDictionaryPackage({
      ...(version === undefined ? {} : {version}),
      ...(sourceDirectory === undefined ? {} : {sourceDirectory}),
      ...(outputDirectory === undefined ? {} : {outputDirectory}),
    });
    console.log(
      `Published offline dictionary (${manifest.version}): ${manifest.fileCount} files, `
      + `${(manifest.archive.sizeBytes / (1024 * 1024)).toFixed(1)} MB archive, `
      + `sha256=${manifest.archive.sha256}`,
    );
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : String(cause));
    process.exitCode = 1;
  }
}
