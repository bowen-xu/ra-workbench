// Original workspace/disk_restoration.rs. The connection stays owned from physical proof through index + journal ACK.
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { FileChange, FileVersion } from '@research-assistant/agent-core/workspace';
import type { AppStore } from '../../../storage/index.mts';
import type { Connection } from '../../../storage/connection.mts';
import { DiskTarget, LeaseError } from '../../workspace.mts';
import { FileIndex } from '../../execution-workspace-capture/index.mts';
import type { ApplicationPhase } from '../../repository/proposal-applications.mts';
import { IndexFailure } from '../../execution-workspace-capture/index.mts';
import { Error as E } from '../workspace.mts';
import { versionEqual } from './disk-mutation.mts';

export class DiskRestoration {
  constructor(private readonly index: FileIndex, private readonly indexed: FileVersion | null, private readonly checkOnly: boolean, readonly actual: FileVersion | null) { }
  async updateIndex(tx: Connection, workspaceResource: string, path: string) {
    if (this.checkOnly) {
      if (this.actual === null)
        throw new LeaseError('Conflict');
      try {
        await this.index.checkRegistered(tx, workspaceResource, path, this.actual);
      } catch (cause) {
        if (!(cause instanceof IndexFailure))
          throw cause;
        throw cause.map(() => new E('Lease', new LeaseError('Conflict')));
      }
      return;
    }
    try {
      if (this.indexed !== null) {
        await this.index.updateRegistered(tx, workspaceResource, path, this.indexed, this.actual);
      } else if (this.actual !== null) {
        await this.index.registerCreated(tx, workspaceResource, path, this.actual);
      } else {
        await this.index.checkUnregistered(tx, workspaceResource, path);
      }
    } catch (cause) {
      if (!(cause instanceof IndexFailure))
        throw cause;
      throw cause.map(() => new E('Storage'));
    }
  }
}

async function indexMatches(operation: () => Promise<void>) {
  try {
    await operation();
    return true;
  } catch (cause) {
    if (!(cause instanceof IndexFailure))
      throw cause;
    if (cause.kind === 'Original')
      return false;
    throw cause.map(() => new E('Lease', new LeaseError('Conflict')));
  }
}

export async function restore(store: AppStore, db: Connection, workspaceResource: string, operation: string, change: FileChange, captured: FileIndex | E) {
  const added = change.before === null;
  const replaced = change.before !== null && change.after !== null;
  const version = added ? change.after : change.before;
  if (version === null)
    throw new LeaseError('Conflict');
  let root: string;
  try {
    root = await realpath(store.workspaceResourceDirectory());
  } catch {
    throw new E('Storage');
  }
  if (captured instanceof E)
    throw captured;
  const index = captured;
  const absent = await indexMatches(() => index.checkUnregistered(db, workspaceResource, change.path));
  if (replaced && absent)
    throw new LeaseError('Conflict');
  let indexed: FileVersion | null;
  if (absent) {
    indexed = null;
  } else if (await indexMatches(() => index.checkRegistered(db, workspaceResource, change.path, version))) {
    indexed = version;
  } else {
    if (!replaced || change.after === null)
      throw new LeaseError('Conflict');
    try {
      await index.checkRegistered(db, workspaceResource, change.path, change.after);
    } catch (cause) {
      if (!(cause instanceof IndexFailure))
        throw cause;
      throw cause.map(() => new E('Lease', new LeaseError('Conflict')));
    }
    indexed = change.after;
  }
  let target: DiskTarget;
  try {
    target = await DiskTarget.open(join(root, workspaceResource, 'source'), change.path);
  } catch {
    throw new E('RecoveryRequired');
  }
  try {
    let actual: FileVersion | null;
    try {
      if (added) {
        await target.rollbackAdded(operation, version);
        actual = null;
      } else if (replaced) {
        if (change.after === null)
          throw new LeaseError('Conflict');
        actual = await target.rollbackReplaced(operation, version, change.after);
      } else {
        actual = await target.restoreRemoved(operation, version);
      }
    } catch {
      throw new E('RecoveryRequired');
    }
    return new DiskRestoration(index, indexed, !added && !replaced && !absent, actual);
  } finally {
    await target[Symbol.asyncDispose]();
  }
}

export async function checkPlan(index: FileIndex, tx: Connection, workspaceResource: string, operation: string, target: DiskTarget, actual: FileVersion | null, change: FileChange, phase: ApplicationPhase) {
  const matches = (version: FileVersion | null) => indexMatches(() => version === null ? index.checkUnregistered(tx, workspaceResource, change.path) : index.checkRegistered(tx, workspaceResource, change.path, version));
  if (phase === 'pending' || phase === 'restored') {
    if (!versionEqual(actual, change.before) || !await matches(change.before)) {
      throw new LeaseError('Conflict');
    }
    return;
  }
  if (!await matches(change.before) && !await matches(change.after)) {
    throw new LeaseError('Conflict');
  }
  let preserved;
  try {
    preserved = await target.observePreserved(operation);
  } catch {
    throw new E('RecoveryRequired');
  }
  if (preserved !== null && !versionEqual(preserved, change.before ?? change.after)) {
    throw new LeaseError('Conflict');
  }
  if (!versionEqual(actual, change.before) && !versionEqual(actual, change.after) && !(actual === null && change.before !== null && versionEqual(preserved, change.before))) {
    throw new LeaseError('Conflict');
  }
  if (change.before !== null) {
    if (!versionEqual(actual, change.before) && !versionEqual(preserved, change.before)) {
      throw new LeaseError('Conflict');
    }
  } else if (actual === null && !versionEqual(preserved, change.after)) {
    throw new LeaseError('Conflict');
  }
}
