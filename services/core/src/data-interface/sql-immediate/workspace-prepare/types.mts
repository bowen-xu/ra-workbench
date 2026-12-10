import {rustTrim} from '../../value-functions.mts';
import {createHash} from 'node:crypto';
import {encodeCanonicalJsonValue, decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {ReceiptIdentity, SqlImmediateDiagnostic, SqlImmediateReceipt} from '../types.mts';
import {SqlImmediateFailure} from '../types.mts';
import {CatalogError} from '@research-assistant/agent-core/conversation';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import {PrepareRequestSerde} from '../../../agent/workspace-submission-commands.mts';
import type {PrepareRequest} from '../../../agent/workspace-submission-commands.mts';
import type {FrozenWorkspaceModel, WorkspaceSubmissionRequest} from '../../../agent/workspace-submission.mts';
import type {AppStore} from '../../../storage/app-store.mts';
import type {ConfirmedWorkspace} from '../../../agent/repository/execution-workspaces.mts';
export const WORKSPACE_PREPARE_FAMILY = 'agent.writing.submission.prepare';
export class WorkspacePrepareIntent {
  constructor(readonly request: PrepareRequest, readonly compactRevision: bigint | null) {}
  operation(): string {return this.request.requestId;}
  conversation(): string {return this.request.conversationId;}
  workspaceResource(): string {return this.request.context.manuscriptId;}
}
export class WorkspacePrepareSource {
  constructor(readonly store: AppStore, readonly request: WorkspaceSubmissionRequest, readonly model: FrozenWorkspaceModel, readonly confirmed: ConfirmedWorkspace) {}
}
export type WorkspacePrepareStatus = {readonly kind: 'committed'; readonly record: SubmissionRecord; readonly receipt: SqlImmediateReceipt}
  | {readonly kind: 'notFound'} | {readonly kind: 'unconfirmed'; readonly detail: SqlImmediateDiagnostic};
export function identity(command: WorkspacePrepareIntent): ReceiptIdentity {
  const nil = '00000000-0000-0000-0000-000000000000';
  if ([command.operation(), command.conversation(), command.workspaceResource()].includes(nil)
    || (command.compactRevision !== null && (command.compactRevision < 0n || command.compactRevision > 9007199254740991n))
    || !rustTrim(command.request.text) || Buffer.byteLength(command.request.text) > 1048576
    || (command.compactRevision !== null && rustTrim(command.request.text) !== '/compact')) throw new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));
  let bytes: Uint8Array;
  try {
    const purpose = command.compactRevision === null ? {type: 'regular'} : {type: 'compact', expectedRevision: command.compactRevision};
    bytes = encodeCanonicalJsonValue({schemaVersion: 1n, request: decodeJsonValue(PrepareRequestSerde.encode(command.request)), purpose});
  } catch {throw new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));}
  return {operationId: command.operation(), kind: WORKSPACE_PREPARE_FAMILY, version: 1,
    fingerprint: createHash('sha256').update('agent.writing.submission.prepare:1:').update(bytes).digest()};
}
