// Original workspace/disk/mutate.rs, c54f796: preserve originals before changing directory entries; coordinator owns resolution.
import koffi from 'koffi';
import { MAX_FILE_BYTES, type FileVersion } from '@research-assistant/agent-core/workspace';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { Directory } from '../../instructions/directory.mts';
import { DiskError, DiskTarget, digest, mapped } from '../disk.mts';

let renameApi: ReturnType<ReturnType<typeof koffi.load>['func']> | undefined;
let renamePlatform: string | undefined;

export async function renameExclusive(directory: Directory, from: string, to: string): Promise<void> {
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    throw new DiskError('UnsupportedPlatform');
  }
  if (from.includes('\0') || to.includes('\0'))
    throw new DiskError('Invalid');
  if (renameApi === undefined) {
    const library = koffi.load(process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6');
    renameApi = library.func(process.platform === 'darwin' ? 'int renameatx_np(int olddirfd,const char *oldpath,int newdirfd,const char *newpath,unsigned int flags)' : 'int renameat2(int olddirfd,const char *oldpath,int newdirfd,const char *newpath,unsigned int flags)');
    renamePlatform = process.platform;
  }
  const result = renameApi(directory.fileDescriptor(), from, directory.fileDescriptor(), to, renamePlatform === 'darwin' ? 0x00000004 : 1);
  if (result === 0)
    return;
  const errno = koffi.errno();
  throw new DiskError(errno === koffi.os.errno.EEXIST ? 'Conflict' : renamePlatform === 'darwin' && (errno === koffi.os.errno.ENOSYS || errno === koffi.os.errno.ENOTSUP) ? 'UnsupportedPlatform' : 'RecoveryRequired');
}

async function backup(target: DiskTarget, operation: string): Promise<DiskTarget> {
  if (isNilUuid(operation))
    throw new DiskError('Invalid');
  return new DiskTarget(await mapped('Unavailable', () => target.directory.child('.')), target.parent, `.agent-before-${operation}-${digest(target.relative)}.bak`, target.relative);
}

async function syncEntry(target: DiskTarget): Promise<void> {
  const file = await mapped('RecoveryRequired', () => target.directory.configFile(target.name));
  if (file === null)
    throw new DiskError('RecoveryRequired');
  try {
    await mapped('RecoveryRequired', () => file.sync());
  } finally {
    await file.close();
  }
  await mapped('RecoveryRequired', () => target.directory.sync());
}

async function preserveExisting(target: DiskTarget, operation: string, before: FileVersion): Promise<void> {
  const saved = await backup(target, operation);
  try {
    if (!ownedValueEqual(await target.observe(), before)) {
      throw new DiskError('Conflict');
    }
    await target.checkParent();
    await renameExclusive(target.directory, target.name, saved.name);
    await syncEntry(saved);
    if (!ownedValueEqual(await mapped('RecoveryRequired', () => saved.observe()), before)) {
      throw new DiskError('RecoveryRequired');
    }
  } finally {
    await saved.close();
  }
}

export async function replace(target: DiskTarget, operation: string, before: FileVersion, bytes: Uint8Array, after: FileVersion): Promise<FileVersion> {
  if (BigInt(bytes.length) > MAX_FILE_BYTES || after.byte_size !== BigInt(bytes.length) || after.sha256 !== digest(bytes)) {
    throw new DiskError('Invalid');
  }
  await preserveExisting(target, operation, before);
  return mapped('RecoveryRequired', () => target.create(operation, bytes, after));
}

export async function remove(target: DiskTarget, operation: string, before: FileVersion): Promise<void> {
  await preserveExisting(target, operation, before);
  if (await mapped('RecoveryRequired', () => target.observe()) !== null) {
    throw new DiskError('RecoveryRequired');
  }
}

export async function restorePreserved(target: DiskTarget, operation: string, before: FileVersion): Promise<FileVersion> {
  const saved = await backup(target, operation);
  try {
    if (!ownedValueEqual(await saved.observe(), before)) {
      throw new DiskError('Conflict');
    }
    await target.checkParent();
    await renameExclusive(target.directory, saved.name, target.name);
    await syncEntry(target);
    const actual = await mapped('RecoveryRequired', () => target.observe());
    if (actual === null || !ownedValueEqual(actual, before)) {
      throw new DiskError('RecoveryRequired');
    }
    return actual;
  } finally {
    await saved.close();
  }
}

export async function observePreserved(target: DiskTarget, operation: string): Promise<FileVersion | null> {
  const saved = await backup(target, operation);
  try {
    return await saved.observe();
  } finally {
    await saved.close();
  }
}

export async function rollbackReplaced(target: DiskTarget, operation: string, before: FileVersion, after: FileVersion): Promise<FileVersion> {
  const displaced = await backup(target, operation);
  try {
    displaced.name = `.agent-create-${operation}-${digest(target.relative)}.rollback`;
    const original = await observePreserved(target, operation);
    const savedAfter = await displaced.observe();
    if (savedAfter !== null && !ownedValueEqual(savedAfter, after)) {
      throw new DiskError('RecoveryRequired');
    }
    if (original === null)
      return restoreRemoved(target, operation, before);
    await reconcilePreserved(target, operation, before);
    if (await target.observe() !== null) {
      if (savedAfter !== null)
        throw new DiskError('RecoveryRequired');
      await target.reconcileCreate(operation, after);
      await target.checkParent();
      await renameExclusive(target.directory, target.name, displaced.name);
    }
    const actual = await displaced.observe();
    if (actual !== null) {
      if (!ownedValueEqual(actual, after))
        throw new DiskError('RecoveryRequired');
      await syncEntry(displaced);
      if (!ownedValueEqual(await displaced.observe(), after)) {
        throw new DiskError('RecoveryRequired');
      }
    }
    return restoreRemoved(target, operation, before);
  } finally {
    await displaced.close();
  }
}

export async function rollbackAdded(target: DiskTarget, operation: string, after: FileVersion): Promise<void> {
  if (await observePreserved(target, operation) !== null) {
    await reconcilePreserved(target, operation, after);
    if (await target.observe() !== null)
      throw new DiskError('RecoveryRequired');
    return;
  }
  await target.reconcileCreate(operation, after);
  await remove(target, operation, after);
}

export async function restoreRemoved(target: DiskTarget, operation: string, before: FileVersion): Promise<FileVersion> {
  const saved = await observePreserved(target, operation);
  const actual = await target.observe();
  if (saved !== null && actual === null && ownedValueEqual(saved, before)) {
    return restorePreserved(target, operation, before);
  }
  if (saved === null && actual !== null && ownedValueEqual(actual, before)) {
    await syncEntry(target);
    const checked = await mapped('RecoveryRequired', () => target.observe());
    if (checked !== null && ownedValueEqual(checked, before))
      return checked;
  }
  throw new DiskError('RecoveryRequired');
}

export async function reconcilePreserved(target: DiskTarget, operation: string, expected: FileVersion): Promise<void> {
  const saved = await backup(target, operation);
  try {
    if (!ownedValueEqual(await saved.observe(), expected)) {
      throw new DiskError('RecoveryRequired');
    }
    await syncEntry(saved);
    if (!ownedValueEqual(await mapped('RecoveryRequired', () => saved.observe()), expected)) {
      throw new DiskError('RecoveryRequired');
    }
  } finally {
    await saved.close();
  }
}
