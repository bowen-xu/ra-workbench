// Original responses_state/admission.rs, c54f796: durable model intent shares checkpoint transaction.
import { parse as parseUuid, stringify as stringifyUuid } from '../../../runtime/uuid.mts';
import { ModelError } from '@research-assistant/agent-core/model';
import { decodeAgentEvent, type ModelIdentity } from '@research-assistant/agent-core/protocol';
import { SubmissionInputSerde, validateSubmissionInputWithImageReferences } from '@research-assistant/agent-core/submission';
import { ownedValueEqual, rustTrim } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import type { ResponsesStateScope } from '../responses-state.mts';
import type { ResponsesReceipt } from '../../model/responses-transport.mts';
import { readActive } from '../context-windows.mts';
import { readImageManifest } from '../submissions.mts';

export function requireRunningAttempt(db: Connection, scope: ResponsesStateScope, receipt: ResponsesReceipt): Promise<void> {
  return requireRunningRequest(db, scope, receipt.request_id, receipt.requested_model);
}

export async function requireRunningRequest(db: Connection, scope: ResponsesStateScope, requestId: string, requestedModel: ModelIdentity): Promise<void> {
  let row;
  try {
    row = await db.get("select payload_json from agent_items where conversation_id=?1 and schema_version=1 and json_extract(payload_json,'$.payload.turnId')=?2 and json_extract(payload_json,'$.payload.type') in ('turnStarted','turnFinished','modelRequestStarted','modelRequestFinished','modelRequestFailed','modelCompactionFinished') order by ordinal desc limit 1", [scope.conversation_id, scope.turn_id]);
  } catch {
    throw new ModelError('Unavailable');
  }
  if (row === undefined)
    throw new ModelError('InvalidRequest');
  let event;
  try {
    event = decodeAgentEvent(String(row.payload_json));
  } catch {
    throw new ModelError('InvalidStream');
  }
  if (event.conversationId() !== scope.conversation_id) {
    throw new ModelError('InvalidStream');
  }
  let checkpoint;
  try {
    checkpoint = await readActive(db, scope.conversation_id);
  } catch {
    throw new ModelError('InvalidStream');
  }
  if (checkpoint !== null && event.seq() <= checkpoint.source_watermark) {
    throw new ModelError('InvalidRequest');
  }
  const payload = event.payload();
  if (payload.type !== 'modelRequestStarted' || payload.turnId !== scope.turn_id || payload.attemptId !== requestId || !ownedValueEqual(payload.model, scope.model) || !ownedValueEqual(payload.model, requestedModel)) {
    throw new ModelError('InvalidRequest');
  }
}

export async function validateScope(db: Connection, scope: ResponsesStateScope): Promise<void> {
  let row;
  try {
    row = await db.get('select s.request_id,s.input_json from agent_submissions s join agent_conversations c on c.id=s.conversation_id where s.conversation_id=?1 and s.turn_id=?2 and s.context_snapshot_id=?3 and s.schema_version=1 and c.archived=0', [scope.conversation_id, scope.turn_id, scope.context_snapshot_id]);
  } catch {
    throw new ModelError('Unavailable');
  }
  if (row === undefined)
    throw new ModelError('InvalidRequest');
  let input;
  try {
    input = SubmissionInputSerde.decode(Buffer.from(String(row.input_json)));
  } catch {
    throw new ModelError('InvalidStream');
  }
  let images: Awaited<ReturnType<typeof readImageManifest>> = [];
  if (rustTrim(input.text) === '') {
    try {
      images = await readImageManifest(db, scope.conversation_id, stringifyUuid(parseUuid(String(row.request_id))));
    } catch {
      throw new ModelError('InvalidStream');
    }
  }
  try {
    validateSubmissionInputWithImageReferences(input, images);
  } catch {
    throw new ModelError('InvalidStream');
  }
  if (!ownedValueEqual(input.model, scope.model)) {
    throw new ModelError('InvalidRequest');
  }
}
