// Original current checkpoint CAS. Historical operation receipts retain their original session identity.
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { AppStore } from '../../../storage/index.mts';
import type { Connection } from '../../../storage/connection.mts';
import type { CheckpointRecord, DocumentCheckpoint } from '../../workspace-checkpoint-contracts.mts';
import type { ExecutionWorkspaceRequest, ReadCheckpoint } from '../../execution-workspace-capture.mts';
import type { ApplicationFile, ApplicationScope, EditorRestoration } from '../../repository/proposal-applications.mts';
import type { StoredUndo } from '../../repository/proposal-undos.mts';
import { DiskTarget, LeaseError } from '../../workspace.mts';
import { WorkspaceSubmissionError } from '../../workspace-submission.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { IndexFailure } from '../../execution-workspace-capture/index.mts';
import { Error as E } from '../workspace.mts';
import type { EditorObservation } from './apply-editor.mts';
import type { RestorationSource } from './restoration-source.mts';
import { versionEqual } from './disk-mutation.mts';

export interface UndoCheckpointVersion {
  path: string;
  revision: bigint;
  stateVersion: bigint;
}
export const UndoCheckpointVersionSerde = defineSerde<UndoCheckpointVersion>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    path: { shape: { kind: 'string' } },
    revision: { shape: { kind: 'u64' } },
    stateVersion: { shape: { kind: 'u64' } },
  },
});
const conflict = () => Flow.original(new E('Lease', new LeaseError('Conflict')));

export async function readIn(tx: Connection, source: ReadCheckpoint | null, request: ExecutionWorkspaceRequest, versions: readonly UndoCheckpointVersion[]) {
  try {
    return await readWith(request, versions, async (workspaceResource, path) => {
      if (source === null)
        throw conflict();
      try {
        return await source(tx, workspaceResource, path);
      } catch {
        throw conflict();
      }
    });
  } catch (cause) {
    if (Flow.isStatic(cause, (value): value is E => value instanceof E)) {
      throw cause.intoStatic();
    }
    throw cause;
  }
}

export async function readWith<P>(request: ExecutionWorkspaceRequest, versions: readonly UndoCheckpointVersion[], readCheckpoint: (workspaceResource: string, path: string) => Promise<CheckpointRecord | null>) {
  const records = new Map<string, DocumentCheckpoint>();
  if (versions.length > request.buffers.length)
    throw conflict();
  for (const version of versions) {
    const buffer = request.buffers.find(buffer => buffer.path === version.path);
    if (!buffer)
      throw conflict();
    const record = await readCheckpoint(request.resourceId, version.path);
    if (record === null || version.revision === 0n || version.revision > 9007199254740991n || version.stateVersion > 9007199254740991n || record.revision !== version.revision || record.checkpoint.version !== version.stateVersion || record.checkpoint.content !== buffer.text || record.checkpoint.savedSha256 !== buffer.expectedDiskSha256 || record.checkpoint.saveIntent !== null || records.has(version.path)) {
      throw conflict();
    }
    records.set(version.path, record.checkpoint);
  }
  return records;
}

export async function readEditorWith<P>(current: EditorObservation, proof: UndoCheckpointVersion, readCheckpoint: () => Promise<CheckpointRecord | null>) {
  const record = await readCheckpoint();
  if (record === null || proof.path !== current.path || proof.revision === 0n || proof.revision > 9007199254740991n || proof.stateVersion > 9007199254740991n || record.revision !== proof.revision || record.checkpoint.version !== proof.stateVersion || record.checkpoint.content !== current.text || record.checkpoint.saveIntent !== null) {
    throw conflict();
  }
  return record.checkpoint;
}

export function authorizeRebuilt(checkpoint: DocumentCheckpoint, original: ApplicationScope, request: string, saved: StoredUndo, file: ApplicationFile) {
  const change = saved.changes.find(change => change.path === file.path);
  const before = change?.before;
  if (!change || before === null || before === undefined)
    throw new LeaseError('Conflict');
  const sourceMatches = (operation: string, hash: string) => checkpoint.operations.some(source => source.operationId === operation && source.conversationId === original.conversation && source.requestId === request && source.resultSha256 === hash);
  if (!sourceMatches(original.operation, before.sha256)) {
    throw new LeaseError('Conflict');
  }
  if (file.phase === 'acknowledged') {
    const target = file.target;
    const receipt = checkpoint.editorReceipt;
    const after = change.after;
    if (target.kind !== 'Editor' || target.result_revision === null || receipt === null || after === null || receipt.operationId !== saved.application.operation_id || receipt.sessionId !== target.expected.session_id || receipt.revision !== target.result_revision || receipt.text !== checkpoint.content || !sourceMatches(saved.application.operation_id, after.sha256)) {
      throw new LeaseError('Conflict');
    }
  }
}

export function authorizeRestored(checkpoint: DocumentCheckpoint, original: ApplicationScope, request: string, saved: StoredUndo, file: ApplicationFile, restoration: EditorRestoration) {
  authorizeRebuilt(checkpoint, original, request, saved, file);
  const before = saved.changes.find(change => change.path === file.path)?.before;
  const receipt = checkpoint.editorReceipt;
  if (before === null || before === undefined || receipt === null || receipt.operationId !== restoration.id || receipt.sessionId !== restoration.expected.session_id || receipt.revision !== restoration.result_revision || receipt.text !== checkpoint.content || !checkpoint.operations.some(source => source.operationId === restoration.id && source.conversationId === original.conversation && source.requestId === request && source.resultSha256 === before.sha256)) {
    throw new LeaseError('Conflict');
  }
}

export async function checkEditorDisk<P>(store: AppStore, tx: Connection, original: ApplicationScope, saved: StoredUndo, file: ApplicationFile, checkpoint: DocumentCheckpoint, reader: RestorationSource<P>) {
  let disk;
  try {
    let root: string;
    try {
      root = await realpath(store.workspaceResourceDirectory());
    } catch {
      throw new E('Storage');
    }
    let target: DiskTarget;
    try {
      target = await DiskTarget.open(join(root, original.workspaceResource, 'source'), file.path);
    } catch {
      throw new E('RecoveryRequired');
    }
    try {
      try {
        disk = await target.observe();
      } catch {
        throw new E('RecoveryRequired');
      }
    } finally {
      await target[Symbol.asyncDispose]();
    }
    const change = saved.changes.find(change => change.path === file.path);
    const before = change?.before;
    if (disk === null || !change || before === null || before === undefined || checkpoint.savedSha256 !== disk.sha256 || disk.executable !== before.executable || !versionEqual(disk, change.before) && !versionEqual(disk, change.after)) {
      throw new LeaseError('Conflict');
    }
  } catch (cause) {
    throw Flow.original(E.from(cause));
  }
  const index = await reader.index(file.path);
  try {
    await index.checkRegistered(tx, original.workspaceResource, file.path, disk);
  } catch (cause) {
    if (!(cause instanceof IndexFailure))
      throw cause;
    throw Flow.original(cause.map(error => new E('Submission', new WorkspaceSubmissionError('Context', error))));
  }
}
// Same Core bindings used by the original in-module regression tests.
export type { ReadCheckpoint };
