// Rebuilt compensation uses current checkpoint CAS plus immutable old operation-specific receipts.
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppStore } from '../../../storage/index.mts';
import type { Connection } from '../../../storage/connection.mts';
import type { DocumentCheckpoint } from '../../workspace-checkpoint-contracts.mts';
import type { ApplicationFile, ApplicationScope, EditorRestoration } from '../../repository/proposal-applications.mts';
import { FileVersionSerde, type FileChange } from '@research-assistant/agent-core/workspace';
import { LeaseError, DiskTarget } from '../../workspace.mts';
import { WorkspaceSubmissionError } from '../../workspace-submission.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import type { RestorationSource } from './restoration-source.mts';
import { IndexFailure } from '../../execution-workspace-capture/index.mts';
import { Error as E } from '../workspace.mts';

function sourceMatches(checkpoint: DocumentCheckpoint, scope: ApplicationScope, request: string, operation: string, hash: string) {
  return checkpoint.operations.some(source => source.operationId === operation && source.conversationId === scope.conversation && source.requestId === request && source.resultSha256 === hash);
}

function requireOriginalSource(checkpoint: DocumentCheckpoint, scope: ApplicationScope, request: string, change: FileChange) {
  if (change.after === null || !sourceMatches(checkpoint, scope, request, scope.operation, change.after.sha256)) {
    throw new E('Lease', new LeaseError('Conflict'));
  }
}

export function authorizeRebuilt(checkpoint: DocumentCheckpoint, scope: ApplicationScope, request: string, change: FileChange, file: ApplicationFile) {
  requireOriginalSource(checkpoint, scope, request, change);
  const target = file.target, receipt = checkpoint.editorReceipt;
  if (target.kind !== 'Editor' || target.result_revision === null || receipt === null || receipt.operationId !== scope.operation || receipt.sessionId !== target.expected.session_id || receipt.revision !== target.result_revision || receipt.text !== checkpoint.content) {
    throw new E('Lease', new LeaseError('Conflict'));
  }
}

export function authorizeRestored(checkpoint: DocumentCheckpoint, scope: ApplicationScope, request: string, change: FileChange, restoration: EditorRestoration) {
  requireOriginalSource(checkpoint, scope, request, change);
  const before = change.before, receipt = checkpoint.editorReceipt;
  if (before === null || receipt === null || receipt.operationId !== restoration.id || receipt.sessionId !== restoration.expected.session_id || receipt.revision !== restoration.result_revision || receipt.text !== checkpoint.content || !sourceMatches(checkpoint, scope, request, restoration.id, before.sha256)) {
    throw new E('Lease', new LeaseError('Conflict'));
  }
}

export async function checkEditorDisk<P>(store: AppStore, tx: Connection, scope: ApplicationScope, change: FileChange, checkpoint: DocumentCheckpoint, reader: RestorationSource<P>) {
  let disk;
  try {
    let root: string;
    try {
      root = await realpath(store.workspaceResourceDirectory());
    } catch {
      throw new E('Storage');
    }
    let target;
    try {
      target = await DiskTarget.open(join(root, scope.workspaceResource, 'source'), change.path);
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
    const recorded = change.source, before = change.before;
    if (disk === null || recorded === null || before === null || checkpoint.savedSha256 !== disk.sha256 || disk.executable !== before.executable || recorded.resource_id !== `${scope.workspaceResource}/${change.path}` || recorded.revision !== `sha256:${disk.sha256}` && (change.after === null || !Buffer.from(FileVersionSerde.encode(change.after)).equals(Buffer.from(FileVersionSerde.encode(disk))))) {
      throw new LeaseError('Conflict');
    }
  } catch (cause) {
    throw Flow.original(E.from(cause));
  }
  const index = await reader.index(change.path);
  try {
    await index.checkRegistered(tx, scope.workspaceResource, change.path, disk);
  } catch (cause) {
    if (!(cause instanceof IndexFailure))
      throw cause;
    throw Flow.original(cause.map(error => new E('Submission', new WorkspaceSubmissionError('Context', error))));
  }
}
