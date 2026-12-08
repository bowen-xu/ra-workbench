import {randomBytes, createHash} from 'node:crypto';
import {constants, type BigIntStats} from 'node:fs';
import {open, lstat, realpath, readdir, unlink, rmdir, type FileHandle} from 'node:fs/promises';
import path from 'node:path';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {RuntimePluginCatalog} from '../../runtime-plugins/index.mts';
import {forCatalog, TemporaryDirectory, type StagingSession} from '../../runtime-plugins/native/staging.mts';
import type {Statement, TextColumnStreamResult} from '../../storage/connection.mts';
import {PluginDataError} from '../errors.mts';

export const FILE_CHUNK_BYTES = 64 * 1024;
export interface FileResultBudget {readonly inputBytes: number; readonly outputBytes: number}
interface OwnedFile {readonly name: string; readonly file: FileHandle; identity: BigIntStats | undefined; closed: boolean; removed: boolean}
function invalid(code = 'plugin_file_result_invalid'): PluginDataError {
  return new PluginDataError(code, '插件请求文件的状态、内容或所有权无效。', 'notStarted');
}
async function directoryIdentity(directory: string): Promise<BigIntStats> {
  const metadata = await lstat(directory, {bigint: true}), uid = process.geteuid?.();
  if (uid === undefined || !metadata.isDirectory() || metadata.uid !== BigInt(uid) || (metadata.mode & 0o7777n) !== 0o700n
    || await realpath(directory) !== directory) throw invalid();
  return metadata;
}
function validFile(metadata: BigIntStats): boolean {
  const uid = process.geteuid?.();
  return uid !== undefined && metadata.isFile() && metadata.uid === BigInt(uid) && metadata.nlink === 1n
    && ((metadata.mode & 0o7777n) === 0o600n || (metadata.mode & 0o7777n) === 0o400n);
}

/** All descriptors belong to Core. The backend receives bytes only, never a
 * handle, path or fd. No cleanup runs until its actual SQL/Core I/O settles. */
export class RequestFileLease implements AsyncDisposable {
  private initialization: Promise<void> | undefined;
  private initialized = false;
  private sealedInput: BigIntStats | undefined;
  private inputSha256 = '';
  private readonly inputHash = createHash('sha256');
  private inputTask: Promise<TextColumnStreamResult> | undefined;
  private io: Promise<unknown> | undefined;
  private closing: Promise<void> | undefined;
  private active = true;
  private inputSize = 0;
  private inputOffset = 0;
  private inputEof = false;
  private outputSize = 0;
  private readonly outputHash = createHash('sha256');
  private sealed = false;
  private cleaned = false;
  private constructor(private readonly session: StagingSession, private readonly directory: TemporaryDirectory,
    private readonly identity: BigIntStats, private readonly files: OwnedFile[],
    private readonly budget: FileResultBudget, private readonly withinBudget: () => void) {}

  static async create(catalog: RuntimePluginCatalog, budget: FileResultBudget, onCreated?: (owner: RequestFileLease) => void | (() => void), withinBudget: () => void = () => {}): Promise<RequestFileLease> {
    for (const limit of [budget.inputBytes, budget.outputBytes]) if (!Number.isSafeInteger(limit) || limit < 0) throw invalid('plugin_file_budget_invalid');
    const session = await forCatalog(catalog);
    let directory: TemporaryDirectory | undefined, owner: RequestFileLease | undefined;
    let releaseOwner: (() => void) | void = undefined;
    const files: OwnedFile[] = [];
    try {
      // This legacy input prefix is Core-only; after Core dies all its SQL
      // workers die too. A live shared backend has never received its path.
      directory = await TemporaryDirectory.create(session.path(), 'research-native-input-');
      const identity = await directoryIdentity(directory.path());
      const created = new RequestFileLease(session, directory, identity, files, Object.freeze({...budget}), withinBudget); owner = created;
      const initialization = Promise.resolve().then(() => created.initialize());
      created.initialization = initialization; initialization.catch(() => undefined);
      releaseOwner = onCreated?.(created); await initialization; return created;
    } catch (cause) {
      try {
        if (owner !== undefined) {await owner.close(); releaseOwner?.();}
        else {if (directory !== undefined) await rmdir(directory.path()); await session[Symbol.asyncDispose]();}
      } catch (cleanup) {throw new AggregateError([cause, cleanup], 'plugin_file_cleanup_unconfirmed', {cause});}
      throw cause;
    }
  }
  private async initialize(): Promise<void> {
    for (const suffix of ['input', 'output']) {
      this.withinBudget();
      if (!this.active) throw invalid('plugin_file_phase_invalid');
      const name = path.join(this.directory.path(), `${randomBytes(16).toString('hex')}.${suffix}`);
      const file = await open(name, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
      const owned: OwnedFile = {name, file, identity: undefined, closed: false, removed: false};
      this.files.push(owned); // Track the actual fd before any stat/other await.
      const metadata = await file.stat({bigint: true}); owned.identity = metadata;
      if (!validFile(metadata) || metadata.size !== 0n) throw invalid();
      if (!this.active) throw invalid('plugin_file_phase_invalid');
    }
    this.initialized = true;
  }
  private async checkDirectory(): Promise<void> {
    const actual = await directoryIdentity(this.directory.path());
    if (actual.dev !== this.identity.dev || actual.ino !== this.identity.ino) throw invalid();
  }
  private get input(): OwnedFile {const value = this.files[0]; if (value === undefined) throw invalid(); return value;}
  private get output(): OwnedFile {const value = this.files[1]; if (value === undefined) throw invalid(); return value;}
  private available(): void {this.withinBudget(); if (!this.initialized || !this.active || this.io !== undefined || this.sealed) throw invalid('plugin_file_phase_invalid');}
  private async check(owned: OwnedFile): Promise<BigIntStats> {
    await this.checkDirectory();
    const identity = owned.identity;
    if (identity === undefined || owned.closed || owned.removed) throw invalid();
    const opened = await owned.file.stat({bigint: true}), named = await lstat(owned.name, {bigint: true});
    if (!validFile(opened) || !validFile(named) || opened.dev !== identity.dev || opened.ino !== identity.ino
      || named.dev !== opened.dev || named.ino !== opened.ino) throw invalid();
    return opened;
  }
  openInput(statement: Statement, signal?: AbortSignal): Promise<void> {
    this.available(); if (this.inputTask !== undefined || statement.streamTextColumn === undefined) return Promise.reject(invalid('plugin_file_phase_invalid'));
    const stream = statement.streamTextColumn.bind(statement);
    const task = (async () => {
      await this.check(this.input);
      const result = await stream(this.input.file.fd, signal, this.budget.inputBytes);
      const metadata = await this.check(this.input);
      if (metadata.size !== BigInt(result.byteSize) || result.byteSize > this.budget.inputBytes) throw invalid();
      await this.input.file.sync(); await this.input.file.chmod(0o400);
      const hash = createHash('sha256'), buffer = Buffer.alloc(FILE_CHUNK_BYTES);
      for (let position = 0; position < result.byteSize;) {
        this.withinBudget();
        const {bytesRead} = await this.input.file.read(buffer, 0, Math.min(buffer.length, result.byteSize - position), position);
        if (bytesRead === 0) throw invalid(); hash.update(buffer.subarray(0, bytesRead)); position += bytesRead;
      }
      if (hash.digest('hex') !== result.sha256) throw invalid();
      this.withinBudget();
      this.inputSize = result.byteSize; this.inputSha256 = result.sha256; this.sealedInput = await this.check(this.input); return result;
    })();
    this.inputTask = task; task.catch(() => undefined); return task.then(() => undefined);
  }
  async readInput(): Promise<{readonly bytes: Buffer; readonly eof: boolean}> {
    this.available(); if (this.inputTask === undefined || this.inputEof) throw invalid('plugin_file_phase_invalid');
    const task = (async () => {
      await this.inputTask;
      const before = await this.check(this.input), sealed = this.sealedInput;
      if (sealed === undefined || before.size !== sealed.size || before.mtimeNs !== sealed.mtimeNs || before.ctimeNs !== sealed.ctimeNs) throw invalid();
      if (this.inputOffset === this.inputSize) {
        if (this.inputHash.digest('hex') !== this.inputSha256) throw invalid();
        this.inputEof = true; return {bytes: Buffer.alloc(0), eof: true};
      }
      const bytes = Buffer.alloc(Math.min(FILE_CHUNK_BYTES, this.inputSize - this.inputOffset));
      for (let offset = 0; offset < bytes.length;) {
        this.withinBudget();
        const {bytesRead} = await this.input.file.read(bytes, offset, bytes.length - offset, this.inputOffset + offset);
        if (bytesRead === 0) throw invalid(); offset += bytesRead;
      }
      const after = await this.check(this.input);
      if (after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) throw invalid();
      this.inputHash.update(bytes); this.inputOffset += bytes.length; return {bytes, eof: false};
    })();
    this.io = task; try {return await task;} finally {if (this.io === task) this.io = undefined;}
  }
  async appendOutput(bytes: Uint8Array): Promise<void> {
    this.available();
    if (!this.inputEof || bytes.length === 0 || bytes.length > FILE_CHUNK_BYTES) throw invalid('plugin_file_phase_invalid');
    if (this.outputSize + bytes.length > this.budget.outputBytes) throw invalid('plugin_file_output_limit');
    const ownedBytes = Uint8Array.from(bytes);
    const task = (async () => {
      await this.check(this.output);
      for (let offset = 0; offset < ownedBytes.length;) {
        this.withinBudget();
        const {bytesWritten} = await this.output.file.write(ownedBytes, offset, ownedBytes.length - offset, this.outputSize);
        if (bytesWritten <= 0) throw invalid();
        this.outputHash.update(ownedBytes.subarray(offset, offset + bytesWritten)); offset += bytesWritten; this.outputSize += bytesWritten;
      }
    })();
    this.io = task; try {await task;} finally {if (this.io === task) this.io = undefined;}
  }
  async seal(): Promise<JsonValue> {
    this.available(); if (!this.inputEof) throw invalid('plugin_file_phase_invalid'); this.sealed = true;
    const task = (async () => {
      await this.output.file.sync(); await this.output.file.chmod(0o400);
      const before = await this.check(this.output);
      if (before.size !== BigInt(this.outputSize)) throw invalid();
      const bytes = Buffer.alloc(this.outputSize), hash = createHash('sha256');
      for (let offset = 0; offset < bytes.length;) {
        this.withinBudget();
        const {bytesRead} = await this.output.file.read(bytes, offset, Math.min(FILE_CHUNK_BYTES, bytes.length - offset), offset);
        if (bytesRead === 0) throw invalid(); hash.update(bytes.subarray(offset, offset + bytesRead)); offset += bytesRead;
      }
      const after = await this.check(this.output);
      if (after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs
        || hash.digest('hex') !== this.outputHash.copy().digest('hex')) throw invalid();
      // The existing exact decoder owns a complete value. This is bounded by
      // outputBytes, not an end-to-end low-memory or preemptible decoder.
      this.withinBudget(); const value = decodeJsonValue(bytes); this.withinBudget(); return value;
    })();
    this.io = task; try {return await task;} finally {if (this.io === task) this.io = undefined;}
  }
  close(): Promise<void> {
    if (this.cleaned) return Promise.resolve();
    if (this.closing !== undefined) return this.closing;
    this.active = false;
    const closing = (async () => {
      // A live SQL worker fault may keep this pending forever. Never close or
      // reuse its fd merely because a connection close/observer rejected.
      await Promise.allSettled([this.initialization, this.inputTask, this.io]);
      for (const owned of this.files) {
        if (!owned.closed) {await owned.file.close(); owned.closed = true;}
        if (!owned.removed) {
          await this.checkDirectory(); const identity = owned.identity;
          if (identity === undefined) throw invalid();
          const named = await lstat(owned.name, {bigint: true});
          if (!validFile(named) || named.dev !== identity.dev || named.ino !== identity.ino) throw invalid();
          await unlink(owned.name); owned.removed = true;
        }
      }
      await this.checkDirectory();
      if ((await readdir(this.directory.path())).length !== 0) throw invalid();
      // Never recursively delete a directory that may have been replaced.
      await rmdir(this.directory.path()); await this.session[Symbol.asyncDispose](); this.cleaned = true;
    })();
    this.closing = closing;
    void closing.catch(() => {if (this.closing === closing) this.closing = undefined;}); return closing;
  }
  [Symbol.asyncDispose](): Promise<void> {return this.close();}
}
