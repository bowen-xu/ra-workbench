// Original workspace/discard.rs, c54f796: parent-side durable journal survives removal of the lease directory itself.
import type { BigIntStats } from 'node:fs';
import { WorkspaceIdentitySerde, validateManifest, type WorkspaceIdentity } from '@research-assistant/agent-core/workspace';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { Directory, NativeFile } from '../instructions/directory.mts';
import { LeaseError } from '../workspace.mts';
import { present, OwnershipLock, type WorkspaceStore } from './lease.mts';
import { MARKER } from './execution.mts';
import * as storage from './storage.mts';

export type DiscardState = 'Pending' | 'Complete';

interface Deletion {
  readonly identity: WorkspaceIdentity;
  readonly device: bigint;
  readonly inode: bigint;
}
const DeletionSerde = defineSerde<Deletion>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    identity: { shape: WorkspaceIdentitySerde.shape },
    device: { shape: { kind: 'u64' } },
    inode: { shape: { kind: 'u64' } },
  },
});
export const journalName = (identity: WorkspaceIdentity): string => `deleting-${identity.lease_id}.json`;
export const receiptName = (identity: WorkspaceIdentity): string => `discarded-${identity.lease_id}.json`;

async function readDeletion(file: NativeFile): Promise<Deletion> {
  const chunks: Buffer[] = [];
  let remaining = 8193, position = 0;
  while (remaining > 0) {
    const buffer = Buffer.alloc(remaining);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
    if (bytesRead === 0)
      break;
    position += bytesRead;
    remaining -= bytesRead;
    chunks.push(buffer.subarray(0, bytesRead));
  }
  const bytes = Buffer.concat(chunks);
  if (bytes.length > 8192)
    throw new LeaseError('Budget');
  let deletion;
  try {
    deletion = DeletionSerde.decode(bytes);
  } catch {
    throw new LeaseError('Invalid');
  }
  validateManifest({
    schema_version: 1,
    identity: deletion.identity,
    files: [],
  });
  return deletion;
}

export async function state(store: WorkspaceStore, expected: WorkspaceIdentity): Promise<DiscardState | null> {
  try {
    for (const [name, state] of [[receiptName(expected), 'Complete'], [journalName(expected), 'Pending']] as const) {
      const file = await store.root.configFile(name);
      if (file !== null) {
        try {
          if (!ownedValueEqual((await readDeletion(file)).identity, expected)) {
            throw new LeaseError('Conflict');
          }
          return state;
        } finally {
          await file.close();
        }
      }
    }
    return null;
  } catch (cause) {
    throw LeaseError.from(cause);
  }
}

export async function mark(root: Directory, directory: Directory, identity: WorkspaceIdentity): Promise<void> {
  try {
    await storage.sameChild(root, Buffer.from(identity.lease_id), directory);
    if (await present(directory, MARKER) || await present(root, journalName(identity)) || await present(root, receiptName(identity))) {
      throw new LeaseError('Conflict');
    }
    const [device, inode] = await directory.identity();
    let bytes;
    try {
      bytes = DeletionSerde.encode({
        identity: structuredClone(identity),
        device,
        inode,
      });
    } catch {
      throw new LeaseError('Invalid');
    }
    await (await storage.createFile(root, journalName(identity), bytes, false)).close();
  } catch (cause) {
    throw LeaseError.from(cause);
  }
}

async function lock(file: NativeFile): Promise<void> {
  try {
    await storage.tryLockExclusive(file);
  } catch (cause) {
    throw new LeaseError(storage.wouldBlock(cause) ? 'Busy' : 'Unavailable');
  }
}

export async function discard(store: WorkspaceStore, expected: WorkspaceIdentity): Promise<void> {
  let owner: OwnershipLock | undefined;
  let journal: NativeFile | undefined;
  try {
    if (isNilUuid(expected.lease_id))
      throw new LeaseError('Invalid');
    const completed = receiptName(expected);
    const receipt = await store.root.configFile(completed);
    if (receipt !== null) {
      try {
        const deletion = await readDeletion(receipt);
        const child = await store.root.optionalChild(expected.lease_id);
        try {
          if (!ownedValueEqual(deletion.identity, expected) || child !== null) {
            throw new LeaseError('Conflict');
          }
        } finally {
          await child?.close();
        }
        return await storage.sync(store.root);
      } finally {
        await receipt.close();
      }
    }
    const name = journalName(expected);
    journal = await store.root.configFile(name) ?? undefined;
    if (journal === undefined) {
      const [directory, held] = await store.openOwned(expected);
      owner = held;
      try {
        const [device, inode] = await directory.identity();
        let bytes;
        try {
          bytes = DeletionSerde.encode({
            identity: structuredClone(expected),
            device,
            inode,
          });
        } catch {
          throw new LeaseError('Invalid');
        }
        journal = await storage.createFile(store.root, name, bytes, false);
      } finally {
        await directory.close();
      }
    }
    await lock(journal);
    const metadata = await journal.stat({ bigint: true }) as BigIntStats;
    const deletion = await readDeletion(journal);
    if (!ownedValueEqual(deletion.identity, expected)) {
      throw new LeaseError('Conflict');
    }
    const directory = await store.root.optionalChild(expected.lease_id);
    if (directory !== null) {
      try {
        if (!ownedValueEqual(await directory.identity(), [deletion.device, deletion.inode])) {
          throw new LeaseError('Conflict');
        }
        if (owner === undefined) {
          const file = await directory.configFile('owner.lock');
          if (file !== null) {
            try {
              await lock(file);
              owner = new OwnershipLock(file);
            } catch (cause) {
              await file.close();
              throw cause;
            }
          }
        }
        if (await present(directory, MARKER))
          throw new LeaseError('Incomplete');
        await storage.removeTree(store.root, Buffer.from(expected.lease_id), { value: 100000 }, 0);
      } finally {
        await directory.close();
      }
    }
    const currentFile = await store.root.configFile(name);
    if (currentFile === null)
      throw new LeaseError('Conflict');
    let current;
    try {
      current = await currentFile.stat({ bigint: true }) as BigIntStats;
    } finally {
      await currentFile.close();
    }
    if (current.dev !== metadata.dev || current.ino !== metadata.ino) {
      throw new LeaseError('Conflict');
    }
    if (await present(store.root, completed))
      throw new LeaseError('Conflict');
    await store.root.rename(name, completed);
    await storage.sync(store.root);
  } catch (cause) {
    throw LeaseError.from(cause);
  } finally {
    await owner?.[Symbol.asyncDispose]();
    await journal?.close();
  }
}
