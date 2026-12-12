import { integer as sqlInteger } from '../../../../storage/sql-values.mts';
// Original queued_compaction/settle.rs, c54f796: compact terminal plus exact queue retirement receipt in one transaction.
import { QueueError } from '@research-assistant/agent-core/input-queue';
import { TurnOutcomeSerde, type TurnOutcome } from '@research-assistant/agent-core/protocol';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { Connection } from '../../../../storage/connection.mts';
import * as workspaceSubmission from '../../../workspace-submission.mts';
import { Snapshot, QueueStorageError } from '../../input-queue.mts';
import { refusal, asSql, domain, writing, authorize, currentRequest, queue, saved, saveQueue } from '../queued-compaction.mts';
import { settleCommand, type SettleIntent, type SettleState } from './types.mts';
import { preparation, terminal } from './read.mts';

const ResultSnapshotSerde = defineSerde<{
  readonly queue: string;
  readonly outcome: TurnOutcome;
}>({
  kind: 'struct',
  denyUnknown: true,
  fields: { queue: { shape: { kind: 'string' } }, outcome: { shape: TurnOutcomeSerde.shape } },
});

export async function settleIn(db: Connection, intent: SettleIntent): Promise<SettleState> {
  const command = settleCommand(intent);
  await authorize(db, intent.conversationId, intent.resourceId);
  try {
    const old = await db.get('select conversation_id,command_json,result_json from agent_input_queue_receipts where request_id=?1', [intent.operationId]);
    if (old !== undefined) {
      if (old.conversation_id !== intent.conversationId || old.command_json !== command) {
        throw refusal('Conflict');
      }
      let value;
      try {
        if (typeof old.result_json !== 'string')
          throw new Error();
        value = ResultSnapshotSerde.decode(Buffer.from(old.result_json));
      } catch {
        throw refusal('Corrupt');
      }
      try {
        return {
          queue: Snapshot.decode(value.queue, intent.conversationId),
          outcome: value.outcome,
        };
      } catch (cause) {
        throw domain(cause);
      }
    }
    const prepared = await preparation(db, intent.conversationId, intent.inputId, intent.requestId);
    if (prepared === null)
      throw refusal('Conflict');
    const [claim, frozen] = prepared;
    if (claim.resource_id !== intent.resourceId || claim.expected_queue_revision !== intent.claimRevision) {
      throw refusal('Conflict');
    }
    const record = await saved(db, intent.conversationId, intent.requestId);
    let expected;
    try {
      expected = await workspaceSubmission.readCompactionRevisionIn(db, intent.conversationId, intent.requestId);
    } catch (cause) {
      throw writing(cause);
    }
    if (expected !== claim.expected_revision)
      throw refusal('Corrupt');
    if (await currentRequest(db, intent.conversationId, intent.inputId) !== intent.requestId) {
      throw refusal('Conflict');
    }
    const q = await queue(db, intent.conversationId);
    const original = frozen.inputs().find(input => input.id === intent.inputId);
    if (original === undefined)
      throw refusal('Corrupt');
    if (q.preparing() !== intent.inputId || !ownedValueEqual(q.inputs().find(input => input.id === intent.inputId), original)) {
      throw refusal('Conflict');
    }
    const outcome = await terminal(db, record);
    if (outcome === null)
      throw refusal('Busy');
    let next;
    try {
      next = q.apply(intent.expectedQueueRevision, outcome === 'completed' ? { kind: 'admitted', id: intent.inputId } : { kind: 'release', id: intent.inputId });
    } catch (cause) {
      if (cause instanceof QueueError) {
        throw domain(QueueStorageError.fromQueue(cause));
      }
      throw cause;
    }
    const changed = await db.run('delete from agent_input_queue_previews where input_id=?1 and conversation_id=?2 and request_id=?3', [intent.inputId, intent.conversationId, intent.requestId]);
    if (sqlInteger(changed.changes) !== 1n)
      throw refusal('Conflict');
    const json = await saveQueue(db, next);
    let result;
    try {
      result = new TextDecoder().decode(ResultSnapshotSerde.encode({ queue: json, outcome }));
    } catch {
      throw refusal('Corrupt');
    }
    await db.run('insert into agent_input_queue_receipts(request_id,conversation_id,command_json,result_json) values(?1,?2,?3,?4)', [intent.operationId, intent.conversationId, command, result]);
    return { queue: next, outcome };
  } catch (cause) {
    throw asSql(cause);
  }
}
