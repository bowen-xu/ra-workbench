// Original steering/consumption.rs, c54f796: partial or conflicting history cannot be replayed.
import { SteeringError, type SteeringInput } from '@research-assistant/agent-core/steering';
import { decodeAgentEvent } from '@research-assistant/agent-core/protocol';
import { utf8Length } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';

export async function isConsumed(db: Connection, input: SteeringInput): Promise<boolean> {
  let rows;
  try {
    rows = await db.all("select payload_json from agent_items where conversation_id=?1 and json_extract(payload_json,'$.payload.itemId')=?2 order by ordinal", [input.scope.conversation_id, input.input_id]);
  } catch {
    throw new SteeringError('Unavailable');
  }
  let started = false;
  let complete = false;
  let text = '';
  for (const row of rows) {
    let event;
    try {
      event = decodeAgentEvent(String(row.payload_json));
    } catch {
      throw new SteeringError('Invalid');
    }
    const payload = event.payload();
    if (event.conversationId() !== input.scope.conversation_id || payload.turnId !== input.scope.turn_id || complete) {
      throw new SteeringError('Invalid');
    }
    if (payload.type === 'itemStarted' && payload.kind.type === 'userMessage' && !started) {
      started = true;
    } else if (payload.type === 'textDelta' && started) {
      if (utf8Length(text) + utf8Length(payload.text) > utf8Length(input.text)) {
        throw new SteeringError('Invalid');
      }
      text += payload.text;
    } else if (payload.type === 'itemCompleted' && started && text === input.text) {
      complete = true;
    } else {
      throw new SteeringError('Invalid');
    }
  }
  if (started && !complete)
    throw new SteeringError('Invalid');
  return complete;
}
