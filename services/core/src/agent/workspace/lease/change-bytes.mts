// Original workspace/lease/change_bytes.rs, c54f796: exact version-checked extraction, no proposal publication.
import type { BigIntStats } from 'node:fs';
import { validatePath, MAX_FILE_BYTES, type FileChange, type FileVersion, type WorkspaceFile } from '@research-assistant/agent-core/workspace';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { Directory } from '../../instructions/directory.mts';
import { LeaseError } from '../../workspace.mts';
import type { WorkspaceLease } from '../lease.mts';
import * as tree from '../tree.mts';
import { readAtMost } from '../storage.mts';

export type ChangeSide = 'Before' | 'After';

export async function visitBaselineChangeBytes(lease: WorkspaceLease, changes: readonly FileChange[], sink: (change: FileChange, bytes: Uint8Array) => Promise<void> | void): Promise<void> {
  const baseline = new Map(lease.manifestValue.files.map(entry => [entry.file.path, entry.file.version]));
  for (const change of changes) {
    if (change.before !== null) {
      if (!ownedValueEqual(baseline.get(change.path), change.before)) {
        throw new LeaseError('Conflict');
      }
      await sink(change, await readVersion(lease.base, change.path, change.before, MAX_FILE_BYTES));
    }
  }
}

export async function visitWorkBytes(lease: WorkspaceLease, sink: (file: WorkspaceFile, bytes: Uint8Array) => Promise<void> | void): Promise<void> {
  const files = await tree.scan(lease.work);
  for (const file of files) {
    await sink(file, await readVersion(lease.work, file.path, file.version, MAX_FILE_BYTES));
  }
  if (!ownedValueEqual(await tree.scan(lease.work), files)) {
    throw new LeaseError('Conflict');
  }
}

export async function visitChangeBytes(lease: WorkspaceLease, expected: readonly FileChange[], sink: (change: FileChange, side: ChangeSide, bytes: Uint8Array) => Promise<void> | void): Promise<void> {
  if (!ownedValueEqual(await lease.changes(), expected)) {
    throw new LeaseError('Conflict');
  }
  for (const change of expected) {
    if (change.before !== null) {
      await sink(change, 'Before', await readVersion(lease.base, change.path, change.before, MAX_FILE_BYTES));
    }
    if (change.after !== null) {
      await sink(change, 'After', await readVersion(lease.work, change.path, change.after, MAX_FILE_BYTES));
    }
  }
  if (!ownedValueEqual(await lease.changes(), expected)) {
    throw new LeaseError('Conflict');
  }
}

export async function readVersion(root: Directory, path: string, expected: FileVersion, limit: bigint): Promise<Uint8Array> {
  let parent: Directory | undefined;
  let file;
  try {
    validatePath(path);
    if (expected.byte_size > limit)
      throw new LeaseError('Budget');
    const segments = path.split('/'), name = segments.pop();
    if (name === undefined)
      throw new LeaseError('Invalid');
    parent = await root.child('.');
    for (const segment of segments) {
      const child: Directory = await parent.child(segment);
      await parent.close();
      parent = child;
      if ((await child.identity())[0] !== (await root.identity())[0]) {
        throw new LeaseError('Invalid');
      }
    }
    file = await parent.configFile(name);
    if (file === null)
      throw new LeaseError('Conflict');
    const metadata = await file.stat({ bigint: true }) as BigIntStats;
    if (metadata.nlink !== 1n || metadata.size !== expected.byte_size) {
      throw new LeaseError('Conflict');
    }
    const bytes = await readAtMost(file, expected.byte_size + 1n);
    if (!ownedValueEqual(tree.version(bytes, (metadata.mode & 73n) !== 0n), expected)) {
      throw new LeaseError('Conflict');
    }
    return bytes;
  } catch (cause) {
    throw LeaseError.from(cause);
  } finally {
    await file?.close();
    await parent?.close();
  }
}
