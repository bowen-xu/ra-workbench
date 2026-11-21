/** Test-only libarchive ZIP writer. Malicious member names stay inside the archive;
 * no extraction, private ZIP encoding, or production archive dependency is added. */
import koffi from 'koffi';
import type {UnsafeZipFixtureWriter, ZipEntryWriter} from './zip-fixture-original-contract.mts';

function library() {
  const filename = process.env.RESEARCH_ASSISTANT_TEST_LIBARCHIVE
    ?? (process.platform === 'darwin' ? '/usr/lib/libarchive.2.dylib'
      : process.platform === 'win32' ? 'archive.dll' : 'libarchive.so.13');
  const owner = koffi.load(filename), fn = (signature: string) => owner.func(signature);
  return {
    owner, version: fn('const char *archive_version_string()'),
    create: fn('void *archive_write_new()'), format: fn('int archive_write_set_format_zip(void *archive)'),
    option: fn('int archive_write_set_format_option(void *archive, const char *module, const char *option, const char *value)'),
    open: fn('int archive_write_open_filename(void *archive, const char *filename)'),
    header: fn('int archive_write_header(void *archive, void *entry)'),
    write: fn('intptr_t archive_write_data(void *archive, const void *bytes, size_t length)'),
    finishEntry: fn('int archive_write_finish_entry(void *archive)'),
    close: fn('int archive_write_close(void *archive)'), free: fn('int archive_write_free(void *archive)'),
    entry: fn('void *archive_entry_new()'), freeEntry: fn('void archive_entry_free(void *entry)'),
    pathname: fn('void archive_entry_set_pathname_utf8(void *entry, const char *pathname)'),
    type: fn('void archive_entry_set_filetype(void *entry, unsigned int type)'),
    size: fn('void archive_entry_set_size(void *entry, int64_t size)'),
  };
}
type Api = ReturnType<typeof library>;
let loaded: Api | undefined;
function api(): Api {return loaded ??= library();}
function result(value: unknown, phase: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`LIBARCHIVE_FIXTURE_${phase}_FAILED`);
  }
  return value;
}
function pointer(value: unknown): unknown {
  if (value === null || value === undefined) throw new Error('LIBARCHIVE_FIXTURE_ALLOCATION_FAILED');
  return value;
}
interface Entry {readonly path: string; readonly chunks: Buffer[]}

class LibarchiveFixture implements UnsafeZipFixtureWriter {
  private pending: Entry | null = null;
  private closed = false;
  private constructor(private readonly api: Api, private readonly archive: unknown) {}
  static async open(filename: string): Promise<LibarchiveFixture> {
    const binding = api(), archive = pointer(binding.create());
    try {
      result(binding.format(archive), 'FORMAT');
      result(binding.option(archive, 'zip', 'hdrcharset', 'UTF-8'), 'CHARSET');
      result(binding.open(archive, filename), 'OPEN');
      return new LibarchiveFixture(binding, archive);
    } catch (cause) {
      try {result(binding.free(archive), 'FREE');} catch (cleanup) {throw new AggregateError([cause, cleanup], 'LIBARCHIVE_FIXTURE_OPEN_CLEANUP_FAILED');}
      throw cause;
    }
  }
  async startFile(path: string): Promise<ZipEntryWriter> {
    this.requireOpen();
    if (path.includes('\0')) throw new Error('LIBARCHIVE_FIXTURE_PATH_NUL');
    this.flush();
    const entry: Entry = {path, chunks: []}; this.pending = entry;
    return {writeAll: async bytes => {
      this.requireOpen();
      if (this.pending !== entry) throw new Error('LIBARCHIVE_FIXTURE_ENTRY_CLOSED');
      entry.chunks.push(Buffer.from(bytes));
    }};
  }
  private requireOpen(): void {if (this.closed) throw new Error('LIBARCHIVE_FIXTURE_CLOSED');}
  private flush(): void {
    const current = this.pending;
    if (current === null) return;
    const entry = pointer(this.api.entry()), bytes = Buffer.concat(current.chunks);
    try {
      this.api.pathname(entry, current.path); this.api.type(entry, 0x8000);
      this.api.size(entry, bytes.byteLength); result(this.api.header(this.archive, entry), 'HEADER');
    } finally {this.api.freeEntry(entry);}
    let offset = 0;
    while (offset < bytes.byteLength) {
      const written = result(this.api.write(this.archive, bytes.subarray(offset), bytes.byteLength - offset), 'WRITE');
      if (written === 0 || written > bytes.byteLength - offset) throw new Error('LIBARCHIVE_FIXTURE_WRITE_INCOMPLETE');
      offset += written;
    }
    result(this.api.finishEntry(this.archive), 'ENTRY_FINISH'); this.pending = null;
  }
  async finish(): Promise<void> {
    this.requireOpen();
    let failure: {cause: unknown} | undefined;
    try {this.flush();} catch (cause) {failure = {cause};}
    try {await this[Symbol.asyncDispose]();} catch (cleanup) {
      if (failure) throw new AggregateError([failure.cause, cleanup], 'LIBARCHIVE_FIXTURE_FINISH_CLEANUP_FAILED');
      throw cleanup;
    }
    if (failure) throw failure.cause;
  }
  async [Symbol.asyncDispose](): Promise<void> {
    if (this.closed) return;
    this.closed = true; this.pending = null;
    const failures: unknown[] = [];
    try {result(this.api.close(this.archive), 'CLOSE');} catch (cause) {failures.push(cause);}
    try {result(this.api.free(this.archive), 'FREE');} catch (cause) {failures.push(cause);}
    if (failures.length) throw new AggregateError(failures, 'LIBARCHIVE_FIXTURE_CLEANUP_FAILED');
  }
}
export function openUnsafeZipFixture(filename: string): Promise<UnsafeZipFixtureWriter> {return LibarchiveFixture.open(filename);}
export function unsafeZipFixtureVersion(): string {
  const value: unknown = api().version();
  if (typeof value !== 'string') throw new Error('LIBARCHIVE_FIXTURE_VERSION_INVALID');
  return value;
}
