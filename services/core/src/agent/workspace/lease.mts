// Original workspace/lease.rs, c54f796: explicit descriptor and flock ownership; no automatic file deletion on lease disposal.
import path from 'node:path';
import { realpath } from 'node:fs/promises';
import { WorkspaceManifestSerde, validateManifest, validatePath, compare, type FileChange, type WorkspaceIdentity, type WorkspaceManifest } from '@research-assistant/agent-core/workspace';
import { isNilUuid, ownedValueEqual, compareRustStrings } from '@research-assistant/agent-core/primitives';
import { Directory, NativeFile } from '../instructions/directory.mts';
import { LeaseError } from '../workspace.mts';
import * as storage from './storage.mts';
import * as tree from './tree.mts';
import * as discard from './discard.mts';
import { WorkspaceExecution, MARKER } from './execution.mts';
import * as review from './lease/review.mts';
import * as changeBytes from './lease/change-bytes.mts';

export type { ChangeContent, ReviewContent } from './lease/review.mts';
export type { ChangeSide } from './lease/change-bytes.mts';

export interface WorkspaceInput {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface StorageIdentity {
  readonly path: string;
  readonly device: bigint;
  readonly inode: bigint;
}

export interface TextPatchOperation {
  readonly path: string;
  readonly before: string | null;
  readonly after: string | null;
}

export async function present(directory: Directory, name: string): Promise<boolean> {
  const file = await directory.configFile(name);
  if (file === null)
    return false;
  await file.close();
  return true;
}

class DirectoryOwner {
  references = 1;
  constructor(readonly value: Directory) { }
  retain(): DirectoryOwner {
    this.references++;
    return this;
  }
  async release(): Promise<void> {
    if (--this.references === 0)
      await this.value.close();
  }
}

export class OwnershipLock implements AsyncDisposable {
  released = false;
  references = 1;
  #closed = false;
  constructor(readonly file: NativeFile) { }
  retain(): OwnershipLock {
    if (this.#closed)
      throw new LeaseError('Unavailable');
    this.references++;
    return this;
  }
  async [Symbol.asyncDispose](): Promise<void> {
    if (this.#closed)
      return;
    if (--this.references > 0)
      return;
    this.#closed = true;
    try {
      if (!this.released) {
        try {
          await storage.unlock(this.file);
        } catch {
          process.stderr.write('Agent workspace ownership unlock failed; recovery may remain busy\n');
        }
      }
    } finally {
      await this.file.close();
    }
  }
}

export class WorkspaceStore implements AsyncDisposable {
  readonly root: Directory;
  #closed = false;
  constructor(readonly rootOwner: DirectoryOwner, readonly path: string) {
    this.root = rootOwner.value;
  }
  static async open(rootPath: string, authorize: (identity: StorageIdentity) => Promise<void> | void): Promise<WorkspaceStore> {
    try {
      if (!path.isAbsolute(rootPath) || await realpath(rootPath) !== rootPath) {
        throw new LeaseError('Invalid');
      }
      const root = await Directory.root(rootPath);
      try {
        const [device, inode] = await root.identity();
        await authorize({
          path: rootPath,
          device,
          inode,
        });
        return new WorkspaceStore(new DirectoryOwner(root), rootPath);
      } catch (cause) {
        await root.close();
        throw cause;
      }
    } catch (cause) {
      throw LeaseError.from(cause);
    }
  }
  async create(manifest: WorkspaceManifest, inputs: Iterable<WorkspaceInput>): Promise<WorkspaceLease> {
    try {
      validateManifest(manifest);
      let encoded;
      try {
        encoded = WorkspaceManifestSerde.encode(manifest);
      } catch {
        throw new LeaseError('Invalid');
      }
      if (encoded.length > 32 * 1024 * 1024)
        throw new LeaseError('Budget');
      const name = manifest.identity.lease_id;
      if (await present(this.root, discard.journalName(manifest.identity)) || await present(this.root, discard.receiptName(manifest.identity))) {
        throw new LeaseError('Conflict');
      }
      const directory = await storage.createDirectory(this.root, name);
      let lock: OwnershipLock | undefined;
      let base: Directory | undefined;
      let work: Directory | undefined;
      try {
        const file = await storage.createFile(directory, 'owner.lock', new Uint8Array(), false);
        try {
          await storage.tryLockExclusive(file);
        } catch {
          await file.close();
          throw new LeaseError('Busy');
        }
        lock = new OwnershipLock(file);
        await (await storage.createFile(directory, 'manifest.json', encoded, false)).close();
        base = await storage.createDirectory(directory, 'base');
        work = await storage.createDirectory(directory, 'work');
        const wanted = new Map(manifest.files.map(entry => [entry.file.path, entry.file.version]));
        const written = new Set<string>();
        for (const input of inputs) {
          const expected = wanted.get(input.path);
          if (expected === undefined || written.has(input.path)) {
            throw new LeaseError('Invalid');
          }
          written.add(input.path);
          if (BigInt(input.bytes.length) !== expected.byte_size || !ownedValueEqual(tree.version(input.bytes, expected.executable), expected)) {
            throw new LeaseError('Conflict');
          }
          await storage.writePath(base, input.path, input.bytes, expected.executable);
          await storage.writePath(work, input.path, input.bytes, expected.executable);
        }
        if (written.size !== wanted.size)
          throw new LeaseError('Incomplete');
        if (compare(manifest, await tree.scan(base)).length !== 0 || compare(manifest, await tree.scan(work)).length !== 0) {
          throw new LeaseError('Conflict');
        }
        await (await storage.createFile(directory, 'ready', Buffer.from('1'), false)).close();
        return new WorkspaceLease(this.rootOwner.retain(), directory, base, work, path.join(this.path, name), manifest, lock);
      } catch (cause) {
        await work?.close();
        await base?.close();
        await lock?.[Symbol.asyncDispose]();
        try {
          await storage.removeTree(this.root, Buffer.from(name), { value: 100000 }, 0);
        } catch {
          await directory.close();
          throw new LeaseError('CleanupRequired');
        }
        await directory.close();
        throw cause;
      }
    } catch (cause) {
      throw LeaseError.from(cause);
    }
  }
  async restore(expected: WorkspaceIdentity): Promise<WorkspaceLease> {
    try {
      if (await present(this.root, discard.journalName(expected)) || await present(this.root, discard.receiptName(expected))) {
        throw new LeaseError('Incomplete');
      }
      const [directory, lock, manifest] = await this.openOwned(expected);
      let base: Directory | undefined;
      let work: Directory | undefined;
      try {
        if (await present(directory, 'deleting') || !Buffer.from(await storage.readFile(directory, 'ready', 1n)).equals(Buffer.from('1'))) {
          throw new LeaseError('Incomplete');
        }
        base = await directory.child('base');
        work = await directory.child('work');
        if (compare(manifest, await tree.scan(base)).length !== 0) {
          throw new LeaseError('Conflict');
        }
        return new WorkspaceLease(this.rootOwner.retain(), directory, base, work, path.join(this.path, expected.lease_id), manifest, lock);
      } catch (cause) {
        await work?.close();
        await base?.close();
        await lock[Symbol.asyncDispose]();
        await directory.close();
        throw cause;
      }
    } catch (cause) {
      throw LeaseError.from(cause);
    }
  }
  async openOwned(expected: WorkspaceIdentity): Promise<readonly [Directory, OwnershipLock, WorkspaceManifest]> {
    try {
      if (isNilUuid(expected.lease_id))
        throw new LeaseError('Invalid');
      const directory = await this.root.optionalChild(expected.lease_id);
      if (directory === null)
        throw new LeaseError('Incomplete');
      let lock: OwnershipLock | undefined;
      try {
        const file = await directory.configFile('owner.lock');
        if (file === null)
          throw new LeaseError('Incomplete');
        try {
          await storage.tryLockExclusive(file);
        } catch (cause) {
          await file.close();
          throw new LeaseError(storage.wouldBlock(cause) ? 'Busy' : 'Unavailable');
        }
        lock = new OwnershipLock(file);
        if (await present(directory, MARKER))
          throw new LeaseError('Incomplete');
        const bytes = await storage.readFile(directory, 'manifest.json', 32n * 1024n * 1024n);
        let manifest;
        try {
          manifest = WorkspaceManifestSerde.decode(bytes);
        } catch {
          throw new LeaseError('Invalid');
        }
        validateManifest(manifest);
        if (!ownedValueEqual(manifest.identity, expected)) {
          throw new LeaseError('Conflict');
        }
        return [directory, lock, manifest];
      } catch (cause) {
        await lock?.[Symbol.asyncDispose]();
        await directory.close();
        throw cause;
      }
    } catch (cause) {
      throw LeaseError.from(cause);
    }
  }
  discard(expected: WorkspaceIdentity): Promise<void> {
    return discard.discard(this, expected);
  }
  discardState(expected: WorkspaceIdentity) {
    return discard.state(this, expected);
  }
  async close(): Promise<void> {
    if (this.#closed)
      return;
    this.#closed = true;
    await this.rootOwner.release();
  }
  [Symbol.asyncDispose]() {
    return this.close();
  }
}

export class WorkspaceLease implements AsyncDisposable {
  readonly root: Directory;
  #closed = false;
  constructor(readonly rootOwner: DirectoryOwner, readonly directory: Directory, readonly base: Directory, readonly work: Directory, readonly path: string, readonly manifestValue: WorkspaceManifest, readonly lock: OwnershipLock) {
    this.root = rootOwner.value;
  }
  async releaseForDelivery(): Promise<void> {
    if (this.lock.released)
      return;
    await this.changes();
    await storage.unlock(this.lock.file);
    this.lock.released = true;
  }
  async prepareDiscard(expected: readonly FileChange[]): Promise<void> {
    try {
      if (this.lock.released)
        throw new LeaseError('Unauthorized');
      if (!ownedValueEqual(await this.changes(), expected)) {
        throw new LeaseError('Conflict');
      }
      await discard.mark(this.root, this.directory, this.manifestValue.identity);
    } finally {
      await this.close();
    }
  }
  async beginExecution(): Promise<WorkspaceExecution> {
    const work = await this.workingDirectory();
    const directory = await Directory.root(this.path);
    try {
      if (!ownedValueEqual(await directory.identity(), await this.directory.identity())) {
        throw new LeaseError('Conflict');
      }
      return await WorkspaceExecution.begin(directory, this.lock.retain(), work);
    } catch (cause) {
      await directory.close();
      throw cause;
    }
  }
  manifest(): WorkspaceManifest {
    return this.manifestValue;
  }
  async changes(): Promise<FileChange[]> {
    try {
      if (await present(this.directory, MARKER))
        throw new LeaseError('Busy');
      await storage.sameChild(this.root, Buffer.from(this.manifestValue.identity.lease_id), this.directory);
      await storage.sameChild(this.directory, Buffer.from('base'), this.base);
      await storage.sameChild(this.directory, Buffer.from('work'), this.work);
      if (compare(this.manifestValue, await tree.scan(this.base)).length !== 0) {
        throw new LeaseError('Conflict');
      }
      return compare(this.manifestValue, await tree.scan(this.work));
    } catch (cause) {
      throw LeaseError.from(cause);
    }
  }
  async workingDirectory(): Promise<string> {
    if (this.lock.released)
      throw new LeaseError('Unauthorized');
    try {
      await storage.sameChild(this.root, Buffer.from(this.manifestValue.identity.lease_id), this.directory);
      const candidate = path.join(this.path, 'work');
      const current = await Directory.root(candidate);
      try {
        if (!ownedValueEqual(await current.identity(), await this.work.identity())) {
          throw new LeaseError('Conflict');
        }
      } finally {
        await current.close();
      }
      return candidate;
    } catch (cause) {
      throw LeaseError.from(cause);
    }
  }
  async readText(relative: string): Promise<string | null> {
    try {
      validatePath(relative);
      const bytes = await storage.readPath(this.work, relative, 16n * 1024n * 1024n);
      if (bytes === null)
        return null;
      if (bytes.includes(0))
        throw new LeaseError('Invalid');
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        throw new LeaseError('Invalid');
      }
    } catch (cause) {
      throw LeaseError.from(cause);
    }
  }
  async applyTextOperations(operations: readonly TextPatchOperation[]): Promise<FileChange[]> {
    try {
      if (this.lock.released)
        throw new LeaseError('Unauthorized');
      if (operations.length === 0 || operations.length > 128)
        throw new LeaseError('Invalid');
      const paths = new Set<string>();
      const writes: {
        path: string;
        bytes: Uint8Array;
        remove: boolean;
        existed: boolean;
      }[] = [];
      for (const operation of operations) {
        validatePath(operation.path);
        if (paths.has(operation.path))
          throw new LeaseError('Invalid');
        paths.add(operation.path);
        const current = await storage.readPath(this.work, operation.path, 16n * 1024n * 1024n);
        let text: string | null = null;
        if (current !== null) {
          try {
            text = new TextDecoder('utf-8', { fatal: true }).decode(current);
          } catch {
            throw new LeaseError('Invalid');
          }
        }
        if (current === null && operation.after === null)
          throw new LeaseError('Invalid');
        if (current === null) {
          if (operation.after === null)
            throw new LeaseError('Invalid');
          writes.push({
            path: operation.path,
            bytes: Buffer.from(operation.after),
            remove: false,
            existed: false,
          });
        } else if (operation.after === null) {
          if (text !== operation.before)
            throw new LeaseError('ContentMismatch');
          writes.push({
            path: operation.path,
            bytes: new Uint8Array(),
            remove: true,
            existed: true,
          });
        } else {
          if (operation.before === null)
            throw new LeaseError('ContentMismatch');
          if (text === null)
            throw new LeaseError('Invalid');
          writes.push({
            path: operation.path,
            bytes: Buffer.from(replacePatchContext(text, operation.before, operation.after)),
            remove: false,
            existed: true,
          });
        }
      }
      for (const write of writes) {
        if (write.remove) {
          await storage.removeFile(this.work, write.path);
        } else if (write.existed) {
          await storage.replaceFile(this.work, write.path, write.bytes, false);
        } else {
          await storage.writePath(this.work, write.path, write.bytes, false);
        }
      }
      return this.changes();
    } catch (cause) {
      throw LeaseError.from(cause);
    }
  }
  changeContent(change: FileChange) {
    return review.changeContent(this, change);
  }
  visitBaselineChangeBytes(...args: Tail<Parameters<typeof changeBytes.visitBaselineChangeBytes>>) {
    return changeBytes.visitBaselineChangeBytes(this, ...args);
  }
  visitWorkBytes(...args: Tail<Parameters<typeof changeBytes.visitWorkBytes>>) {
    return changeBytes.visitWorkBytes(this, ...args);
  }
  visitChangeBytes(...args: Tail<Parameters<typeof changeBytes.visitChangeBytes>>) {
    return changeBytes.visitChangeBytes(this, ...args);
  }
  async close(): Promise<void> {
    if (this.#closed)
      return;
    this.#closed = true;
    try {
      await this.work.close();
      await this.base.close();
      await this.directory.close();
      await this.lock[Symbol.asyncDispose]();
    } finally {
      await this.rootOwner.release();
    }
  }
  [Symbol.asyncDispose]() {
    return this.close();
  }
}
type Tail<T extends readonly unknown[]> = T extends readonly [unknown, ...infer R] ? R : never;

export function replacePatchContext(current: string, before: string, after: string): string {
  if (current === before)
    return after;
  if (before === '')
    throw new LeaseError('ContentMismatch');
  const start = current.indexOf(before);
  if (start < 0)
    throw new LeaseError('ContentMismatch');
  if (current.indexOf(before, start + before.length) >= 0) {
    throw new LeaseError('AmbiguousPatch');
  }
  return current.slice(0, start) + after + current.slice(start + before.length);
}
