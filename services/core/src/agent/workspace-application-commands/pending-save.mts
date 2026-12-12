// Original pending_save.rs: terminal discovery requires an exact unsaved host receipt.
import { createHash } from 'node:crypto';
import type { FileChange } from '@research-assistant/agent-core/workspace';
import type { Connection } from '../../storage/connection.mts';
import type { CheckpointRecord } from '../workspace-checkpoint-contracts.mts';
import type { Scope } from '../workspace-application-commands.mts';
import type { StoredApplication } from '../repository/proposal-applications.mts';
import * as applications from '../repository/proposal-applications.mts';
import * as changeSets from '../repository/change-sets.mts';
import { Flow } from '../../ai/structured-resource-validation/flow.mts';
import { Error as CommandError } from '../workspace-commands.mts';
import { error } from './native.mts';
import type { ConfirmedWorkspace } from '../repository/execution-workspaces.mts';

export async function validateWith<P>(db: Connection, scope: Scope, application: StoredApplication, changes: readonly FileChange[], readCheckpoint: (path: string) => Promise<CheckpointRecord | null>, confirmed: ConfirmedWorkspace): Promise<void> {
  if (application.status !== 'applied' && application.status !== 'rolled_back') {
    return;
  }
  let proposal;
  try {
    proposal = await changeSets.readFileOperationIn(db, scope.conversationId, scope.resourceId, scope.proposalId, confirmed);
  } catch (cause) {
    throw Flow.original(error(cause));
  }
  let pending = false;
  for (const file of application.files) {
    if (file.target.kind !== 'Editor' || application.status === 'rolled_back' && file.phase !== 'restored') {
      continue;
    }
    let restoration = null;
    if (application.status === 'rolled_back') {
      try {
        restoration = await applications.readEditorRestorationRecordIn(db, application, file.path);
      } catch (cause) {
        throw Flow.original(error(cause));
      }
      if (restoration === null)
        throw Flow.original(new CommandError('Conflict'));
    }
    const operation = restoration?.id ?? application.operation_id;
    const session = restoration?.expected.session_id ?? file.target.expected.session_id;
    const revision = restoration === null ? file.target.result_revision : restoration.result_revision;
    const record = await readCheckpoint(file.path);
    if (record === null)
      continue;
    const checkpoint = record.checkpoint, receipt = checkpoint.editorReceipt;
    if (receipt === null || receipt.operationId !== operation)
      continue;
    const change = changes.find(change => change.path === file.path);
    if (change === undefined)
      throw Flow.original(new CommandError('Conflict'));
    const version = restoration === null ? change.after : change.before;
    const hash = createHash('sha256').update(receipt.text).digest('hex');
    if (receipt.sessionId !== session || receipt.revision !== revision || version === null || version.sha256 !== hash || version.byte_size !== BigInt(Buffer.byteLength(receipt.text)) || !checkpoint.operations.some(source => source.operationId === operation && source.conversationId === scope.conversationId && source.requestId === proposal.binding.request_id) || !checkpoint.operations.some(source => source.operationId === scope.operationId && source.conversationId === scope.conversationId && source.requestId === proposal.binding.request_id)) {
      throw Flow.original(new CommandError('Conflict'));
    }
    pending ||= checkpoint.savedVersion < (receipt.stateVersion ?? checkpoint.version);
  }
  if (!pending)
    throw Flow.original(new CommandError('Conflict'));
}
