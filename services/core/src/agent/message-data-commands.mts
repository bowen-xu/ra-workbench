// Original core/agent/message_data_commands.rs, c54f796. Read-only inspection retains every bound and SQL byte.
import { parse as parseUuid, stringify as stringifyUuid } from '../runtime/uuid.mts';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, encodeJsonValue, isJsonObject, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { UserInputSerde } from '@research-assistant/workbench-backend-sdk/agent-shapes';
import type { UserInput } from '@research-assistant/agent-api';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import { decodeAgentEvent, encodeAgentEvent, type AgentEvent } from '@research-assistant/agent-core/protocol';
import { SubmissionInputSerde } from '@research-assistant/agent-core/submission';
import type { Connection } from '../storage/connection.mts';
import type { AppStore } from '../storage/index.mts';
import { OwnedTask } from '../runtime-plugins/native/owned-task.mts';
import * as steeringResources from './repository/steering/resources.mts';
import * as submissions from './repository/submissions.mts';
import { ExportCommandError } from './export-commands.mts';

export interface MessageDataRequest {
  conversationId: string;
  turnId: string;
  itemId: string;
  referencesOnly: boolean;
}
export const MessageDataRequestSerde = defineSerde<MessageDataRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    turnId: { shape: { kind: 'uuid' } },
    itemId: { shape: { kind: 'uuid' } },
    referencesOnly: { shape: { kind: 'bool' }, default: false },
  },
});

export interface MessageData {
  schemaVersion: number;
  conversationId: string;
  turnId: string;
  itemId: string;
  events: readonly AgentEvent[];
  frozenSubmission: JsonValue | null;
  userInput: readonly UserInput[];
}
const userInputsSerde = defineSerde<readonly UserInput[]>({ kind: 'array', item: UserInputSerde.shape });
const eventShape = {
  kind: 'custom',
  read() {
    throw new Error('message detail is serialize-only');
  },
  write(value: unknown) {
    return decodeJsonValue(encodeAgentEvent(value as AgentEvent));
  },
} as const;
export const MessageDataSerde = defineSerde<MessageData>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u16' } },
    conversationId: { shape: { kind: 'uuid' } },
    turnId: { shape: { kind: 'uuid' } },
    itemId: { shape: { kind: 'uuid' } },
    events: { shape: { kind: 'array', item: eventShape } },
    frozenSubmission: { shape: { kind: 'option', item: { kind: 'json' } } },
    userInput: { shape: userInputsSerde.shape },
  },
});
export const MESSAGE_EVENTS_SQL = "select schema_version,payload_json from agent_items where conversation_id=?1\n         and json_extract(payload_json,'$.payload.turnId')=?2\n         and json_extract(payload_json,'$.payload.itemId')=?3 order by ordinal limit 50001";
export const MESSAGE_REQUEST_SQL = 'select request_id from agent_submissions where conversation_id=?1 and turn_id=?2';
export const FIRST_USER_SQL = "select json_extract(payload_json,'$.payload.itemId') from agent_items\n                 where conversation_id=?1 and json_extract(payload_json,'$.payload.turnId')=?2\n                 and json_extract(payload_json,'$.payload.type')='itemStarted'\n                 and json_extract(payload_json,'$.payload.kind.type')='userMessage'\n                 order by ordinal limit 1";

export async function read(db: Connection, request: MessageDataRequest): Promise<MessageData> {
  if ([request.conversationId, request.turnId, request.itemId].some(isNilUuid)) {
    throw new ExportCommandError('InvalidInput');
  }
  let rows;
  try {
    rows = await db.all(MESSAGE_EVENTS_SQL, [request.conversationId, request.turnId, request.itemId]);
  } catch {
    throw new ExportCommandError('Unavailable');
  }
  const events: AgentEvent[] = [];
  let bytes = 0, foundItem = false;
  for (const row of rows) {
    if (typeof row.payload_json !== 'string' || typeof row.schema_version !== 'bigint' && !(typeof row.schema_version === 'number' && Number.isSafeInteger(row.schema_version))) {
      throw new ExportCommandError('Unavailable');
    }
    const raw = row.payload_json;
    bytes += Buffer.byteLength(raw);
    if (bytes > 8 * 1024 * 1024 || events.length >= 50000) {
      throw new ExportCommandError('TooLarge');
    }
    if (BigInt(row.schema_version) !== 1n)
      throw new ExportCommandError('Corrupt');
    let event: AgentEvent;
    try {
      event = decodeAgentEvent(raw);
    } catch {
      throw new ExportCommandError('Corrupt');
    }
    let value;
    try {
      value = decodeJsonValue(encodeAgentEvent(event));
    } catch {
      throw new ExportCommandError('Corrupt');
    }
    if (!isJsonObject(value) || !isJsonObject(value.payload)) {
      throw new ExportCommandError('Corrupt');
    }
    const payload = value.payload;
    if (value.conversationId !== request.conversationId || payload.turnId !== request.turnId || payload.itemId !== request.itemId) {
      throw new ExportCommandError('Corrupt');
    }
    foundItem ||= payload.type === 'itemStarted' || payload.type === 'itemAccepted';
    events.push(event);
  }
  if (!foundItem)
    throw new ExportCommandError('NotFound');
  const isUser = events.some(event => {
    const payload = event.payload();
    return payload.type === 'itemStarted' && payload.kind.type === 'userMessage';
  });
  let userInput: readonly UserInput[] = [];
  if (isUser) {
    try {
      [userInput] = await steeringResources.read(db, request.itemId);
    } catch {
      throw new ExportCommandError('Corrupt');
    }
  }
  let requestRow;
  try {
    requestRow = await db.get(MESSAGE_REQUEST_SQL, [request.conversationId, request.turnId]);
  } catch {
    throw new ExportCommandError('Unavailable');
  }
  let frozenSubmission: JsonValue | null = null;
  if (requestRow !== undefined) {
    let id: string;
    try {
      if (typeof requestRow.request_id !== 'string')
        throw new Error();
      id = stringifyUuid(parseUuid(requestRow.request_id));
    } catch {
      throw new ExportCommandError('Corrupt');
    }
    let record;
    try {
      record = await submissions.read(db, request.conversationId, id);
    } catch {
      throw new ExportCommandError('Corrupt');
    }
    if (record === null || record.turn_id !== request.turnId) {
      throw new ExportCommandError('Corrupt');
    }
    if (isUser && userInput.length === 0) {
      let first;
      try {
        first = await db.get(FIRST_USER_SQL, [request.conversationId, request.turnId]);
      } catch {
        throw new ExportCommandError('Unavailable');
      }
      if (first !== undefined) {
        const value = Object.values(first)[0];
        if (value !== null && typeof value !== 'string') {
          throw new ExportCommandError('Unavailable');
        }
        if (value === request.itemId) {
          userInput = structuredClone(record.input.userInput);
        }
      }
    }
    if (!request.referencesOnly) {
      try {
        frozenSubmission = {
          requestId: record.request_id,
          contextSnapshotId: record.context_snapshot_id,
          input: decodeJsonValue(SubmissionInputSerde.encode(record.input)),
        };
      } catch {
        throw new ExportCommandError('Corrupt');
      }
    }
  }
  let size;
  try {
    size = encodeJsonValue(frozenSubmission).length + bytes + userInputsSerde.encode(userInput).length;
  } catch {
    throw new ExportCommandError('Corrupt');
  }
  if (size > 8 * 1024 * 1024)
    throw new ExportCommandError('TooLarge');
  return {
    schemaVersion: 1,
    conversationId: request.conversationId,
    turnId: request.turnId,
    itemId: request.itemId,
    events,
    frozenSubmission,
    userInput,
  };
}

export async function execute(store: AppStore, request: MessageDataRequest): Promise<MessageData> {
  const worker = new OwnedTask(async () => {
    try {
      let guard;
      try {
        guard = await store.connection();
      } catch {
        throw new ExportCommandError('Unavailable');
      }
      try {
        return { ok: true as const, value: await read(guard.raw, request) };
      } finally {
        await guard.close();
      }
    } catch (error) {
      if (error instanceof ExportCommandError)
        return { ok: false as const, error };
      throw error;
    }
  });
  let result;
  try {
    result = await worker.take();
  } catch {
    throw new ExportCommandError('Unavailable');
  }
  if (!result.ok)
    throw result.error;
  return result.value;
}
export const agentReadMessageData = execute;
