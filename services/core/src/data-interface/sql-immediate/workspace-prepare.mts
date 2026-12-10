import type {ReadFence} from '@research-assistant/data-runtime';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import {SqlRepositoryError} from '../../agent/repository/sql-error.mts';
import {MutexPoisonedError} from '../../storage/synchronization.mts';
import {DataRuntimeError} from '@research-assistant/data-runtime';
import {CatalogError} from '@research-assistant/agent-core/conversation';
import * as submissions from '../../agent/repository/submissions.mts';
import * as workspaceSubmission from '../../agent/workspace-submission.mts';
import type {WorkspaceContextReader} from '../../agent/workspace-context.mts';
import {Flow} from '../../ai/structured-resource-validation/flow.mts';
import type {Connection} from '../../storage/connection.mts';
import type {Database} from '../database.mts';
import {SqlImmediateFailure, diagnostic} from './types.mts';
import type {SqlImmediateReceipt} from './types.mts';
import {admissionError, executeSql, unmanaged} from './kernel.mts';
import * as receipts from './receipts.mts';
import {SourcePause} from './workspace-source.mts';
import {identity, WorkspacePrepareIntent, WorkspacePrepareSource} from './workspace-prepare/types.mts';
import {prepareIn, materializationError} from './workspace-prepare/mutation.mts';
export {WorkspacePrepareIntent, WorkspacePrepareSource, WORKSPACE_PREPARE_FAMILY} from './workspace-prepare/types.mts';
export type {WorkspacePrepareStatus} from './workspace-prepare/types.mts';
export {workspacePrepareStatus} from './workspace-prepare/status.mts';
export type PreparedFact = {readonly kind: 'present'; readonly record: SubmissionRecord} | {readonly kind: 'deleted'};
export function failure(command: WorkspacePrepareIntent, fence: ReadFence, phase: string, reason: string): SqlImmediateFailure {return new SqlImmediateFailure('Corrupt', diagnostic(command.operation(), fence, phase, reason));}
export async function recordIn(database: Connection, command: WorkspacePrepareIntent, fence: ReadFence): Promise<SubmissionRecord | null> {
  try {return await submissions.readSql(database, command.conversation(), command.operation());}
  catch (cause) {if (!(cause instanceof SqlRepositoryError)) throw cause; if (cause.kind === 'Sql') throw receipts.storage(command.operation(), fence, 'workspace-prepare-read', cause.original); throw failure(command, fence, 'workspace-prepare-read', 'workspace_prepare_record_invalid');}
}
export async function committedIn(database: Connection, command: WorkspacePrepareIntent, fence: ReadFence): Promise<PreparedFact> {
  const record = await recordIn(database, command, fence);
  if (!record) {
    let deleted: boolean;
    try {deleted = (await database.get('select exists(select 1 from agent_conversation_deletions where conversation_id=?1) and not exists(select 1 from agent_conversations where id=?1) as deleted', command.conversation()))?.deleted === 1;}
    catch (cause) {throw receipts.storage(command.operation(), fence, 'workspace-prepare-replay', cause);}
    if (deleted) return {kind: 'deleted'};
    throw failure(command, fence, 'workspace-prepare-replay', 'workspace_prepare_record_missing');
  }
  try {workspaceSubmission.validateScope(record, command.workspaceResource());} catch (cause) {if (!(cause instanceof workspaceSubmission.WorkspaceSubmissionError)) throw cause; throw failure(command, fence, 'workspace-prepare-replay', 'workspace_prepare_scope_invalid');}
  let compact: bigint | null;
  try {compact = await workspaceSubmission.readCompactionRevisionIn(database, command.conversation(), command.operation());}
  catch (cause) {if (!(cause instanceof workspaceSubmission.WorkspaceSubmissionError)) throw cause; if (cause.kind === 'Sql') throw receipts.storage(command.operation(), fence, 'workspace-prepare-replay', cause.original); throw failure(command, fence, 'workspace-prepare-replay', 'workspace_prepare_purpose_invalid');}
  let grants: boolean;
  try {grants = (await database.get('select exists(select 1 from agent_turn_resource_grants where turn_id=?1) as grants', record.turn_id))?.grants === 1;}
  catch (cause) {throw receipts.storage(command.operation(), fence, 'workspace-prepare-replay', cause);}
  if (compact !== command.compactRevision || record.input.text !== command.request.text || !grants) throw failure(command, fence, 'workspace-prepare-replay', 'workspace_prepare_result_invalid');
  return {kind: 'present', record};
}
export async function authorize(database: Connection, command: WorkspacePrepareIntent, fence: ReadFence): Promise<void> {
  try {await workspaceSubmission.checkBinding(database, command.conversation(), command.workspaceResource());}
  catch (cause) {throw materializationError(command, fence, cause);}
}
async function replayIn(database: Connection, command: WorkspacePrepareIntent, fence: ReadFence, receipt?: SqlImmediateReceipt): Promise<SubmissionRecord | null> {
  if (receipt) {const fact = await committedIn(database, command, fence); if (fact.kind === 'deleted') throw new SqlImmediateFailure('Domain', new CatalogError('NotFound')); return fact.record;}
  if (await recordIn(database, command, fence)) throw new SqlImmediateFailure('Conflict', diagnostic(command.operation(), fence, 'workspace-prepare-replay', 'legacy_prepare_without_intent_proof'));
  await authorize(database, command, fence); return null;
}
export async function replayWorkspacePrepare(database: Database, command: WorkspacePrepareIntent): Promise<SubmissionRecord | null> {
  const intent = identity(command); const owner = database.owner; if (!owner) throw unmanaged(command.operation()); let entered = false;
  try {return await owner.materializeGuard(async guard => {
    entered = true; const fence = guard.fence();
    return database.raw.run(async connection => {
      if (connection.inTransaction) {guard.block(); throw new SqlImmediateFailure('RecoveryRequired', diagnostic(command.operation(), fence, 'workspace-prepare-replay', 'sql_transaction_already_open'));}
      try {
        await receipts.checkState(connection, command.operation(), fence, 'workspace-prepare-replay'); await receipts.checkCrossKind(connection, command.operation(), fence, 'workspace-prepare-replay');
        return await replayIn(connection, command, fence, await receipts.lookup(connection, intent, fence, 'workspace-prepare-replay'));
      } catch (cause) {if (cause instanceof SqlImmediateFailure && cause.kind === 'Corrupt') guard.block(); throw cause;}
    }).catch(cause => {if (!(cause instanceof MutexPoisonedError)) throw cause; guard.block(); throw failure(command, fence, 'workspace-prepare-replay', 'sql_mutex_poisoned');});
  });} catch (cause) {if (entered || !(cause instanceof DataRuntimeError)) throw cause; throw admissionError(command.operation(), cause);}
}
export async function prepareWorkspaceSubmission(database: Database, command: WorkspacePrepareIntent, source: WorkspacePrepareSource): Promise<SubmissionRecord> {
  try {return await prepareWorkspaceAttempt(database, command, source);} catch (flow) {
    if (flow instanceof Flow && flow.kind === 'fail') throw flow.failure.error;
    if (flow instanceof Flow && flow.kind === 'need') throw new Error('static writing preparation cannot need Native'); throw flow;
  }
}
export function prepareWorkspaceContext(database: Database, command: WorkspacePrepareIntent, source: WorkspacePrepareSource, writing: WorkspaceContextReader): Promise<SubmissionRecord> {return prepareWorkspaceAttempt(database, command, source, writing);}
async function prepareWorkspaceAttempt(database: Database, command: WorkspacePrepareIntent, source: WorkspacePrepareSource, writing?: WorkspaceContextReader): Promise<SubmissionRecord> {
  let intent;
  try {intent = identity(command);} catch (cause) {throw Flow.original(cause);}
  let record: SubmissionRecord | undefined; const pause = new SourcePause(command.operation(), 'workspace-prepare-source-pause');
  const executed = executeSql(database, command.operation(), async (transaction, fence) => {
    await receipts.checkState(transaction, command.operation(), fence, 'workspace-prepare'); await receipts.checkCrossKind(transaction, command.operation(), fence, 'workspace-prepare');
    const receipt = await receipts.lookup(transaction, intent, fence, 'workspace-prepare'); const saved = await replayIn(transaction, command, fence, receipt);
    if (saved) {record = saved; if (!receipt) throw new Error('replay requires an exact receipt'); return receipt;}
    record = await pause.capture(prepareIn(transaction, command, source, fence, writing), fence);
    return receipts.insert(transaction, intent, fence);
  });
  return pause.finish(executed.then(() => {if (!record) throw new Error('successful preparation stores its immutable record'); return record;}));
}
