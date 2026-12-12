// Original repository/running.rs: immutable original evidence of released-copy delivery.
import { createHash } from 'node:crypto';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { Connection } from '../../../storage/connection.mts';
import type { CheckpointRecord } from '../../workspace-checkpoint-contracts.mts';
import type { ApplicationScope } from '../../repository/proposal-applications.mts';
import type { ConfirmedWorkspace } from '../../repository/execution-workspaces.mts';
import type { WorkspaceReview } from '../../workspace-submission/workspace/review.mts';
import * as changeSets from '../../repository/change-sets.mts';
import * as applications from '../../repository/proposal-applications.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { Error as CommandError } from '../../workspace-commands.mts';
import { RunningProof, type Acknowledge } from '../../workspace-delivery-commands.mts';
import { admitted, id, sql } from '../repository.mts';

export async function runningProofWith<P>(db: Connection, request: Acknowledge, review: WorkspaceReview, deliveryId: string, readCheckpoint: (scope: ApplicationScope, path: string) => Promise<CheckpointRecord | null>, confirmed: ConfirmedWorkspace): Promise<RunningProof> {
  try {
    await admitted(db, request, confirmed);
  } catch (cause) {
    throw Flow.original(cause as CommandError);
  }
  const scope = request.scope;
  let proposalRow;
  try {
    proposalRow = await sql(() => db.get(SQL[0], [
      scope.conversationId,
      scope.requestId,
      scope.resourceId,
      scope.contextSnapshotId,
      request.turnId,
      review.binding.lease_id,
      review.binding.manifest_hash,
    ]));
  } catch (cause) {
    throw Flow.original(cause as CommandError);
  }
  const persist = async (proof: RunningProof, evidence: JsonValue): Promise<RunningProof> => {
    try {
      return await persistRunningProof(db, request, review, deliveryId, proof, evidence);
    } catch (cause) {
      throw Flow.original(cause as CommandError);
    }
  };
  if (proposalRow === undefined) {
    if (review.changes.length !== 0) {
      throw Flow.original(new CommandError('RecoveryRequired'));
    }
    return persist(RunningProof.Empty, { schemaVersion: 1n, kind: 'empty' });
  }
  let proposal;
  try {
    proposal = id(String(proposalRow.id));
  } catch (cause) {
    throw Flow.original(cause as CommandError);
  }
  let frozen;
  try {
    frozen = await changeSets.readIn(db, scope.conversationId, scope.resourceId, proposal, confirmed);
  } catch {
    throw Flow.original(new CommandError('Conflict'));
  }
  if (!ownedValueEqual(frozen.binding, review.binding) || !ownedValueEqual(frozen.changes, review.changes) || frozen.binding.request_id !== scope.requestId || frozen.binding.context_snapshot_id !== scope.contextSnapshotId || frozen.binding.turn_id !== request.turnId) {
    throw Flow.original(new CommandError('Conflict'));
  }
  if (frozen.status === 'rejected') {
    return persist(RunningProof.Rejected, {
      schemaVersion: 1n,
      kind: 'rejected',
      proposalId: proposal,
    });
  }
  if (frozen.status !== 'applied') {
    throw Flow.original(new CommandError('RecoveryRequired'));
  }
  let application;
  try {
    application = await applications.findIn(db, scope.conversationId, scope.resourceId, proposal, confirmed);
  } catch {
    throw Flow.original(new CommandError('Conflict'));
  }
  if (application === null || application.status !== 'applied' || application.files.some(file => file.phase !== 'acknowledged')) {
    throw Flow.original(new CommandError('RecoveryRequired'));
  }
  const editors: JsonValue[] = [];
  for (const file of application.files) {
    if (file.target.kind !== 'Editor')
      continue;
    const record = await readCheckpoint({
      conversation: scope.conversationId,
      workspaceResource: scope.resourceId,
      proposal,
      operation: application.operation_id,
    }, file.path);
    if (record === null || record.checkpoint.editorReceipt === null) {
      throw Flow.original(new CommandError('RecoveryRequired'));
    }
    const checkpoint = record.checkpoint;
    const receipt = checkpoint.editorReceipt!;
    const after = frozen.changes.find(change => change.path === file.path)?.after;
    if (after == null)
      throw Flow.original(new CommandError('Conflict'));
    const hash = createHash('sha256').update(receipt.text).digest('hex');
    if (receipt.operationId !== application.operation_id || receipt.sessionId !== file.target.expected.session_id || file.target.result_revision !== receipt.revision || after.sha256 !== hash || after.byte_size !== BigInt(Buffer.byteLength(receipt.text)) || checkpoint.savedVersion < (receipt.stateVersion ?? checkpoint.version) || !checkpoint.operations.some(source => source.operationId === receipt.operationId && source.conversationId === scope.conversationId && source.requestId === scope.requestId && source.resultSha256 === hash)) {
      throw Flow.original(new CommandError('RecoveryRequired'));
    }
    editors.push({
      path: file.path,
      sessionId: receipt.sessionId,
      revision: receipt.revision,
      resultSha256: hash,
      stateVersion: receipt.stateVersion ?? checkpoint.version,
      savedVersion: checkpoint.savedVersion,
      savedSha256: checkpoint.savedSha256,
    });
  }
  return persist(RunningProof.Applied, {
    schemaVersion: 1n,
    kind: 'applied',
    proposalId: proposal,
    operationId: application.operation_id,
    editors,
  });
}

async function persistRunningProof(db: Connection, request: Acknowledge, review: WorkspaceReview, deliveryId: string, proof: RunningProof, evidence: JsonValue): Promise<RunningProof> {
  let json;
  try {
    json = new TextDecoder().decode(encodeCanonicalJsonValue(evidence));
  } catch {
    throw new CommandError('Conflict');
  }
  const scope = request.scope;
  const params = [
    deliveryId,
    scope.conversationId,
    scope.requestId,
    request.turnId,
    scope.contextSnapshotId,
    scope.resourceId,
    review.binding.lease_id,
    review.binding.manifest_hash,
    json,
  ];
  const inserted = await sql(() => db.run(SQL[1], params));
  if (BigInt(inserted.changes) === 0n) {
    const matches = await sql(() => db.get(SQL[2], params));
    if (!Boolean(Object.values(matches!)[0]))
      throw new CommandError('Conflict');
  }
  return proof;
}
const SQL = [
  "select id from agent_change_sets where conversation_id=?1 and request_id=?2 and resource_id=?3 and context_snapshot_id=?4 and turn_id=?5 and lease_id=?6 and manifest_hash=?7 order by created_at desc,id desc limit 1",
  "insert into agent_workspace_delivery_proofs(delivery_id,conversation_id,request_id,turn_id,context_snapshot_id,resource_id,lease_id,manifest_hash,proof_json) values(?1,?2,?3,?4,?5,?6,?7,?8,?9) on conflict do nothing",
  "select exists(select 1 from agent_workspace_delivery_proofs where delivery_id=?1 and conversation_id=?2 and request_id=?3 and turn_id=?4 and context_snapshot_id=?5 and resource_id=?6 and lease_id=?7 and manifest_hash=?8 and proof_json=?9)",
] as const;
