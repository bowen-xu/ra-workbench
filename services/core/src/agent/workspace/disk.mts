// Original workspace/disk.rs, c54f796: anchored staged hard-link publication and explicit reconciliation after publication.
import path from 'node:path';
import { constants, type BigIntStats } from 'node:fs';
import { createHash } from 'node:crypto';
import { validatePath, MAX_FILE_BYTES, type FileVersion } from '@research-assistant/agent-core/workspace';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { Directory, NativeFile } from '../instructions/directory.mts';
import * as storage from './storage.mts';
import * as mutate from './disk/mutate.mts';

export class DiskError extends Error {
  constructor(readonly code: 'UnsupportedPlatform' | 'Invalid' | 'Conflict' | 'Unavailable' | 'RecoveryRequired') {
    super({
      UnsupportedPlatform: 'exclusive file renaming is unavailable on this platform',
      Invalid: 'invalid proposal file',
      Conflict: 'proposal destination changed or is occupied',
      Unavailable: 'proposal file storage unavailable',
      RecoveryRequired: 'proposal file publication requires reconciliation',
    }[code]);
    this.name = 'DiskError';
  }
}

export async function mapped<T>(code: DiskError['code'], body: () => Promise<T> | T): Promise<T> {
  try {
    return await body();
  } catch {
    throw new DiskError(code);
  }
}
export const digest = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');

export class DiskTarget implements AsyncDisposable {
  constructor(readonly directory: Directory, readonly parent: string, public name: string, readonly relative: string) { }
  static async open(root: string, relative: string): Promise<DiskTarget> {
    if (!path.isAbsolute(root))
      throw new DiskError('Invalid');
    try {
      validatePath(relative);
    } catch {
      throw new DiskError('Invalid');
    }
    let directory = await mapped('Conflict', () => Directory.root(root));
    let parent = root;
    try {
      const device = (await mapped('Unavailable', () => directory.identity()))[0];
      const parts = relative.split('/');
      for (const part of parts.slice(0, -1)) {
        const child = await mapped('Conflict', () => directory.child(part));
        await directory.close();
        directory = child;
        if ((await mapped('Unavailable', () => directory.identity()))[0] !== device) {
          throw new DiskError('Conflict');
        }
        parent = path.join(parent, part);
      }
      const name = parts.at(-1);
      if (name === undefined)
        throw new DiskError('Invalid');
      return new DiskTarget(directory, parent, name, relative);
    } catch (cause) {
      await directory.close();
      throw cause;
    }
  }
  async checkParent(): Promise<void> {
    const current = await mapped('Conflict', () => Directory.root(this.parent));
    try {
      if (!ownedValueEqual(await mapped('Unavailable', () => current.identity()), await mapped('Unavailable', () => this.directory.identity()))) {
        throw new DiskError('Conflict');
      }
    } finally {
      await current.close();
    }
  }
  temporaryName(operation: string): string {
    return `.agent-create-${operation}-${digest(this.relative)}.tmp`;
  }
  async create(operation: string, bytes: Uint8Array, expected: FileVersion): Promise<FileVersion> {
    if (isNilUuid(operation) || BigInt(bytes.length) > MAX_FILE_BYTES || expected.byte_size !== BigInt(bytes.length) || expected.sha256 !== digest(bytes)) {
      throw new DiskError('Invalid');
    }
    await this.checkParent();
    const temporary = this.temporaryName(operation);
    let file: NativeFile;
    try {
      file = storage.openAt(this.directory, temporary, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | storage.cloexec(), 0o600);
    } catch (cause) {
      throw new DiskError(cause !== null && typeof cause === 'object' && 'code' in cause && cause.code === 'EEXIST' ? 'RecoveryRequired' : 'Unavailable');
    }
    try {
      let prepared: unknown;
      try {
        await mapped('Unavailable', () => storage.writeAll(file, bytes));
        await mapped('Unavailable', () => file.chmod(expected.executable ? 0o700 : 0o600));
        await mapped('Unavailable', () => file.sync());
        await this.checkParent();
        try {
          storage.linkAt(this.directory, temporary, this.name);
        } catch (cause) {
          throw new DiskError(cause !== null && typeof cause === 'object' && 'code' in cause && cause.code === 'EEXIST' ? 'Conflict' : 'Unavailable');
        }
      } catch (cause) {
        prepared = cause;
      }
      if (prepared !== undefined) {
        await mapped('RecoveryRequired', () => storage.unlinkAt(this.directory, temporary));
        await mapped('RecoveryRequired', () => this.directory.sync());
        throw prepared;
      }
      await mapped('RecoveryRequired', () => this.directory.sync());
      await mapped('RecoveryRequired', () => storage.unlinkAt(this.directory, temporary));
      await mapped('RecoveryRequired', () => this.directory.sync());
      await mapped('RecoveryRequired', () => this.checkParent());
      const actual = await mapped('RecoveryRequired', () => this.observe());
      if (actual === null || !ownedValueEqual(actual, expected)) {
        throw new DiskError('RecoveryRequired');
      }
      return actual;
    } finally {
      await file.close();
    }
  }
  observe(): Promise<FileVersion | null> {
    return this.observeWithLinks(1n);
  }
  async observeWithLinks(links: bigint): Promise<FileVersion | null> {
    await this.checkParent();
    const file = await mapped('Conflict', () => this.directory.configFile(this.name));
    if (file === null)
      return null;
    try {
      const before = await mapped('Unavailable', () => file.stat({ bigint: true })) as BigIntStats;
      if (!before.isFile() || before.nlink !== links || before.size > MAX_FILE_BYTES) {
        throw new DiskError('Conflict');
      }
      const hash = createHash('sha256'), buffer = Buffer.alloc(65536);
      let size = 0n;
      for (;;) {
        const { bytesRead } = await mapped('Unavailable', () => file.read(buffer, 0, buffer.length, null));
        if (bytesRead === 0)
          break;
        size += BigInt(bytesRead);
        if (size > MAX_FILE_BYTES)
          throw new DiskError('Conflict');
        hash.update(buffer.subarray(0, bytesRead));
      }
      const after = await mapped('Unavailable', () => file.stat({ bigint: true })) as BigIntStats;
      const currentFile = await mapped('Conflict', () => this.directory.configFile(this.name));
      if (currentFile === null)
        throw new DiskError('Conflict');
      let current: BigIntStats;
      try {
        current = await mapped('Unavailable', () => currentFile.stat({ bigint: true })) as BigIntStats;
      } finally {
        await currentFile.close();
      }
      if (before.size !== size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs || before.ino !== current.ino || before.dev !== current.dev || current.nlink !== links || after.size !== current.size || after.ctimeNs !== current.ctimeNs) {
        throw new DiskError('Conflict');
      }
      await this.checkParent();
      return {
        sha256: hash.digest('hex'),
        byte_size: size,
        executable: (after.mode & 73n) !== 0n,
      };
    } finally {
      await file.close();
    }
  }
  async reconcileCreate(operation: string, expected: FileVersion): Promise<FileVersion> {
    if (isNilUuid(operation) || expected.byte_size > MAX_FILE_BYTES) {
      throw new DiskError('Invalid');
    }
    await this.checkParent();
    const temporary = this.temporaryName(operation);
    const stage = await mapped('Conflict', () => this.directory.configFile(temporary));
    if (stage === null) {
      const actual = await this.observe();
      if (actual !== null && ownedValueEqual(actual, expected))
        return actual;
      throw new DiskError('RecoveryRequired');
    }
    let destination: NativeFile | null = null;
    try {
      const staged = await mapped('Unavailable', () => stage.stat({ bigint: true })) as BigIntStats;
      destination = await mapped('Conflict', () => this.directory.configFile(this.name));
      if (destination === null)
        throw new DiskError('RecoveryRequired');
      const targetFileHandle = destination;
      const target = await mapped('Unavailable', () => targetFileHandle.stat({ bigint: true })) as BigIntStats;
      if (staged.nlink !== 2n || target.nlink !== 2n || staged.ino !== target.ino || staged.dev !== target.dev) {
        throw new DiskError('Conflict');
      }
      if (!ownedValueEqual(await this.observeWithLinks(2n), expected)) {
        throw new DiskError('Conflict');
      }
      await mapped('RecoveryRequired', () => stage.sync());
      await mapped('RecoveryRequired', () => this.directory.sync());
      await this.checkParent();
      const currentFile = await mapped('Conflict', () => this.directory.configFile(temporary));
      if (currentFile === null)
        throw new DiskError('Conflict');
      let current: BigIntStats;
      try {
        current = await mapped('Unavailable', () => currentFile.stat({ bigint: true })) as BigIntStats;
      } finally {
        await currentFile.close();
      }
      const targetFile = await mapped('Conflict', () => this.directory.configFile(this.name));
      if (targetFile === null)
        throw new DiskError('Conflict');
      let currentTarget: BigIntStats;
      try {
        currentTarget = await mapped('Unavailable', () => targetFile.stat({ bigint: true })) as BigIntStats;
      } finally {
        await targetFile.close();
      }
      if (current.ino !== staged.ino || current.dev !== staged.dev || current.nlink !== 2n || current.ctimeNs !== staged.ctimeNs || currentTarget.ino !== current.ino || currentTarget.dev !== current.dev) {
        throw new DiskError('Conflict');
      }
      await mapped('RecoveryRequired', () => storage.unlinkAt(this.directory, temporary));
      await mapped('RecoveryRequired', () => this.directory.sync());
      const actual = await mapped('RecoveryRequired', () => this.observe());
      if (actual === null || !ownedValueEqual(actual, expected)) {
        throw new DiskError('RecoveryRequired');
      }
      return actual;
    } finally {
      await destination?.close();
      await stage.close();
    }
  }
  rollbackAdded(operation: string, after: FileVersion) {
    return mutate.rollbackAdded(this, operation, after);
  }
  restoreRemoved(operation: string, before: FileVersion) {
    return mutate.restoreRemoved(this, operation, before);
  }
  replace(operation: string, before: FileVersion, bytes: Uint8Array, after: FileVersion) {
    return mutate.replace(this, operation, before, bytes, after);
  }
  remove(operation: string, before: FileVersion) {
    return mutate.remove(this, operation, before);
  }
  restorePreserved(operation: string, before: FileVersion) {
    return mutate.restorePreserved(this, operation, before);
  }
  observePreserved(operation: string) {
    return mutate.observePreserved(this, operation);
  }
  rollbackReplaced(operation: string, before: FileVersion, after: FileVersion) {
    return mutate.rollbackReplaced(this, operation, before, after);
  }
  reconcilePreserved(operation: string, expected: FileVersion) {
    return mutate.reconcilePreserved(this, operation, expected);
  }
  close() {
    return this.directory.close();
  }
  [Symbol.asyncDispose]() {
    return this.close();
  }
}
