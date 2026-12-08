import path from 'node:path';
import {constants, type BigIntStats} from 'node:fs';
import {open, lstat, realpath, type FileHandle} from 'node:fs/promises';

// Old collectors reject this prefix rather than treating a new live backend
// as an abandoned legacy Native host. A downgrade may therefore fail closed.
export const BACKEND_DIRECTORY_PREFIX = 'research-plugin-backend-';
const OWNER = 'backend-owner.json', LIMIT = 1024;
type State = {readonly formatVersion: 1; readonly state: 'pending' | 'closed'}
  | {readonly formatVersion: 1; readonly state: 'running'; readonly processGroupId: number};

function invalid(): Error {return Object.assign(new Error('backend staging ownership changed'), {code: 'EINVAL'});}
function code(error: unknown): unknown {return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;}
async function directoryIdentity(directory: string): Promise<BigIntStats> {
  const metadata = await lstat(directory, {bigint: true}), uid = process.geteuid?.();
  if (!metadata.isDirectory() || uid === undefined || metadata.uid !== BigInt(uid) || (metadata.mode & 0o7777n) !== 0o700n
    || await realpath(directory) !== directory) throw invalid();
  return metadata;
}
function validFile(metadata: BigIntStats): boolean {
  const uid = process.geteuid?.();
  return metadata.isFile() && uid !== undefined && metadata.uid === BigInt(uid) && (metadata.mode & 0o7777n) === 0o600n && metadata.nlink === 1n;
}
async function syncDirectory(directory: string): Promise<void> {
  const expected = await directoryIdentity(directory);
  const opened = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const actual = await opened.stat({bigint: true});
    if (actual.dev !== expected.dev || actual.ino !== expected.ino) throw invalid();
    await opened.sync();
  } finally {await opened.close();}
}

/** Core's marker is durable before spawn; it is never a plugin-selected path. */
export class BackendStagingOwner {
  private closed = false;
  private constructor(private readonly directory: string, private file: FileHandle | null,
    private readonly identity: {readonly dev: bigint; readonly ino: bigint}) {}

  static async create(directory: string): Promise<BackendStagingOwner> {
    await directoryIdentity(directory);
    const file = await open(path.join(directory, OWNER), constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
    try {
      const metadata = await file.stat({bigint: true});
      if (!validFile(metadata)) throw invalid();
      const owner = new BackendStagingOwner(directory, file, metadata);
      await owner.write({formatVersion: 1, state: 'pending'});
      // Persist the directory entry as well as the marker bytes before spawn.
      await syncDirectory(directory);
      await syncDirectory(path.dirname(directory));
      return owner;
    } catch (cause) {await file.close().catch(() => undefined); throw cause;}
  }

  async markRunning(processGroupId: number): Promise<void> {
    if (!Number.isInteger(processGroupId) || processGroupId <= 1 || processGroupId > 2147483647) throw invalid();
    await this.write({formatVersion: 1, state: 'running', processGroupId});
  }
  async markClosed(): Promise<void> {
    if (this.closed) return;
    await this.write({formatVersion: 1, state: 'closed'});
    await this.detach(); this.closed = true;
  }
  /** An unsettled spawn keeps pending on disk; closing this descriptor is not closure proof. */
  async detach(): Promise<void> {const file = this.file; this.file = null; await file?.close();}
  private async write(state: State): Promise<void> {
    await directoryIdentity(this.directory);
    const file = this.file;
    if (file === null) throw invalid();
    const opened = await file.stat({bigint: true}), named = await lstat(path.join(this.directory, OWNER), {bigint: true});
    if (!validFile(opened) || !validFile(named) || opened.dev !== this.identity.dev || opened.ino !== this.identity.ino
      || named.dev !== opened.dev || named.ino !== opened.ino) throw invalid();
    const bytes = Buffer.from(JSON.stringify(state));
    for (let offset = 0; offset < bytes.length;) {
      const result = await file.write(bytes, offset, bytes.length - offset, offset);
      if (result.bytesWritten <= 0) throw invalid();
      offset += result.bytesWritten;
    }
    await file.truncate(bytes.length); await file.sync();
  }
}

/** Unknown, reused or inaccessible identities are retained. No recovery path kills a PID. */
export async function backendDirectoryMayBeInUse(directory: string): Promise<boolean> {
  let file: FileHandle | undefined;
  try {
    await directoryIdentity(directory);
    file = await open(path.join(directory, OWNER), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = await file.stat({bigint: true});
    if (!validFile(before) || before.size > BigInt(LIMIT)) return true;
    const buffer = Buffer.alloc(LIMIT + 1);
    let size = 0;
    while (size < buffer.length) {
      const read = await file.read(buffer, size, buffer.length - size, size);
      if (read.bytesRead === 0) break;
      size += read.bytesRead;
    }
    const after = await file.stat({bigint: true});
    if (BigInt(size) !== before.size || size > LIMIT || before.dev !== after.dev || before.ino !== after.ino
      || before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) return true;
    const text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(buffer.subarray(0, size));
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return true;
    const state = value as Record<string, unknown>;
    if (text === JSON.stringify({formatVersion: 1, state: 'closed'})) return false;
    const pid = state.processGroupId;
    if (state.formatVersion !== 1 || state.state !== 'running' || typeof pid !== 'number' || !Number.isInteger(pid)
      || pid <= 1 || pid > 2147483647 || text !== JSON.stringify({formatVersion: 1, state: 'running', processGroupId: pid})) return true;
    if (process.platform === 'win32') return true;
    // The direct PID may have been reused independently of the original group.
    // Either live/unknown observation retains the directory without signalling it.
    for (const identity of [pid, -pid]) {
      try {process.kill(identity, 0); return true;} catch (cause) {if (code(cause) !== 'ESRCH') return true;}
    }
    return false;
  } catch {return true;}
  finally {await file?.close();}
}
