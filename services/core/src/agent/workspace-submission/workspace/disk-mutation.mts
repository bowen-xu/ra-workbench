// Original workspace/disk_mutation.rs: intent owner supplies this physical mutation and its ACK.
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { FileVersionSerde, type FileChange, type FileVersion } from '@research-assistant/agent-core/workspace';
import type { AppStore } from '../../../storage/index.mts';
import type { Connection } from '../../../storage/connection.mts';
import { DiskTarget, LeaseError, ProposalObjects } from '../../workspace.mts';
import { FileIndex } from '../../execution-workspace-capture/index.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { IndexFailure } from '../../execution-workspace-capture/index.mts';
import { Error as E } from '../workspace.mts';
import { WORKSPACE_SUBMISSION_SQL as SQL } from '../original-sql.mts';

export const versionEqual = (a: FileVersion | null, b: FileVersion | null) => a === null || b === null ? a === b : Buffer.from(FileVersionSerde.encode(a)).equals(Buffer.from(FileVersionSerde.encode(b)));

export class PreparedDiskChange {
  constructor(private readonly sourceIndex: FileIndex, private readonly target: DiskTarget, private readonly before: FileVersion | null, private readonly after: FileVersion | null, private readonly bytes: Uint8Array | null) { }
  index() {
    return this.sourceIndex.clone();
  }
  async execute(operation: string): Promise<FileVersion | null> {
    try {
      if (this.before === null && this.after !== null && this.bytes !== null) {
        return await this.target.create(operation, this.bytes, this.after);
      }
      if (this.before !== null && this.after !== null && this.bytes !== null) {
        return await this.target.replace(operation, this.before, this.bytes, this.after);
      }
      if (this.before !== null && this.after === null && this.bytes === null) {
        await this.target.remove(operation, this.before);
        return null;
      }
      throw new E('RecoveryRequired');
    } catch {
      throw new E('RecoveryRequired');
    } finally {
      await this.target[Symbol.asyncDispose]();
    }
  }
  async close() {
    await this.target[Symbol.asyncDispose]();
  }
}

export async function prepareWithIndex<P>(store: AppStore, tx: Connection, workspaceResource: string, change: FileChange, captureIndex: (path: string) => Promise<FileIndex>) {
  let root: string;
  try {
    root = await realpath(store.workspaceResourceDirectory());
  } catch {
    throw Flow.original(new E('Storage'));
  }
  const index = await captureIndex(change.path);
  try {
    return await prepareInRoot(store, tx, workspaceResource, change, index, root);
  } catch (cause) {
    throw Flow.original(E.from(cause));
  }
}

async function prepareInRoot(store: AppStore, tx: Connection, workspaceResource: string, change: FileChange, index: FileIndex, root: string) {
  const { path, before, after } = change;
  if (before !== null) {
    try {
      await index.checkRegistered(tx, workspaceResource, path, before);
    } catch (cause) {
      if (!(cause instanceof IndexFailure))
        throw cause;
      throw cause.map(() => new E('Lease', new LeaseError('Conflict')));
    }
  } else {
    try {
      await index.checkUnregistered(tx, workspaceResource, path);
    } catch (cause) {
      if (!(cause instanceof IndexFailure))
        throw cause;
      throw cause.map(() => new E('Lease', new LeaseError('Conflict')));
    }
    try {
      await store.checkAbsentWorkspaceFile(root, workspaceResource, path);
    } catch {
      throw new LeaseError('Conflict');
    }
  }
  let target: DiskTarget;
  try {
    target = await DiskTarget.open(join(root, workspaceResource, 'source'), path);
  } catch {
    throw new LeaseError('Conflict');
  }
  let retained = false;
  try {
    let observed;
    try {
      observed = await target.observe();
    } catch {
      throw new LeaseError('Conflict');
    }
    if (!versionEqual(observed, before))
      throw new LeaseError('Conflict');
    let objectsRoot: string;
    try {
      objectsRoot = await realpath(store.contentDirectory());
    } catch {
      throw new E('Storage');
    }
    const objects = await ProposalObjects.open(objectsRoot);
    let bytes: Uint8Array | null = null;
    try {
      if (after !== null) {
        let row;
        try {
          row = await tx.get(SQL['workspace/disk_mutation.rs:prepare_in_root'][0], [after.sha256]);
          if (typeof row?.relative_path !== 'string')
            throw new E('Storage');
        } catch {
          throw new E('Storage');
        }
        bytes = await objects.readRegistered(after, row.relative_path);
      }
    } finally {
      await objects[Symbol.asyncDispose]();
    }
    retained = true;
    return new PreparedDiskChange(index, target, before, after, bytes);
  } finally {
    if (!retained)
      await target[Symbol.asyncDispose]();
  }
}

export async function updateIndexWithSource(index: FileIndex, tx: Connection, workspaceResource: string, path: string, before: FileVersion | null, actual: FileVersion | null) {
  if (before !== null) {
    try {
      await index.updateRegistered(tx, workspaceResource, path, before, actual);
    } catch (cause) {
      if (!(cause instanceof IndexFailure))
        throw cause;
      throw cause.map(() => new E('Storage'));
    }
  } else {
    if (actual === null)
      throw new LeaseError('Conflict');
    try {
      await index.registerCreated(tx, workspaceResource, path, actual);
    } catch (cause) {
      if (!(cause instanceof IndexFailure))
        throw cause;
      throw cause.map(() => new E('Storage'));
    }
  }
}
