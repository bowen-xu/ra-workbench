// Original steering/recovery.rs, c54f796: terminal recovery observes inputs without admitting a new turn.
import { SteeringError, validateSteeringInput, type SteeringInput, type SteeringScope } from '@research-assistant/agent-core/steering';
import { decodeAgentEvent } from '@research-assistant/agent-core/protocol';
import type { Connection } from '../../../storage/connection.mts';
import type { SqliteSteeringStore } from '../steering.mts';
import * as resources from './resources.mts';
import { isConsumed } from './consumption.mts';

export function recoverableChecked(store: SqliteSteeringStore, scope: SteeringScope, check: (db: Connection) => Promise<void>): Promise<SteeringInput[]> {
  return store.run(async (db) => {
    await check(db);
    await requireTerminal(db, scope);
    let rows;
    try {
      rows = await db.all('select input_id,text from agent_steering_inputs where turn_id=?1 order by ordinal', [scope.turn_id]);
    } catch {
      throw new SteeringError('Unavailable');
    }
    const inputs: SteeringInput[] = [];
    for (const row of rows) {
      const value = await resources.input(db, scope, String(row.input_id), String(row.text));
      validateSteeringInput(value);
      if (!await isConsumed(db, value))
        inputs.push(value);
    }
    return inputs;
  });
}

export async function requireTerminal(db: Connection, scope: SteeringScope): Promise<void> {
  let exists, row;
  try {
    exists = (await db.get('select exists(select 1 from agent_submissions s join agent_conversations c on c.id=s.conversation_id where s.turn_id=?1 and s.conversation_id=?2 and c.archived=0) as present', [scope.turn_id, scope.conversation_id]))?.present;
  } catch {
    throw new SteeringError('Unavailable');
  }
  if (!exists)
    throw new SteeringError('Closed');
  try {
    row = await db.get("select payload_json from agent_items where conversation_id=?1 and json_extract(payload_json,'$.payload.turnId')=?2 order by ordinal desc limit 1", [scope.conversation_id, scope.turn_id]);
  } catch {
    throw new SteeringError('Unavailable');
  }
  if (row === undefined)
    throw new SteeringError('Closed');
  let event;
  try {
    event = decodeAgentEvent(String(row.payload_json));
  } catch {
    throw new SteeringError('Invalid');
  }
  const payload = event.payload();
  if (event.conversationId() !== scope.conversation_id) {
    throw new SteeringError('Invalid');
  }
  if (payload.type !== 'turnFinished' || payload.turnId !== scope.turn_id) {
    throw new SteeringError('Closed');
  }
}
