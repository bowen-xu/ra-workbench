// Original repository/stop_hook_audit.rs, c54f796: task-owned transactional Stop admission and result evidence.
import { parse as parseUuid, stringify as stringifyUuid } from '../../runtime/uuid.mts';
import { ModelIdentitySerde, type ModelIdentity, type AgentEvent, type ConversationProjection } from '@research-assistant/agent-core/protocol';
import type { StopEvent, StopHandlerOutput, StopHandlerStatus } from '@research-assistant/agent-core/runner';
import { isNilUuid, ownedValueEqual, rustTrim, utf8Length } from '@research-assistant/agent-core/primitives';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { Database } from '../../data-interface/database.mts';
import type { Connection } from '../../storage/connection.mts';
import type { AgentSessionService } from '../service.mts';
import { StopResolution } from '../compaction-hook-config/native.mts';
import { JournalError } from './journal.mts';
import { readProjection } from './context-windows.mts';

export interface Admission {
  readonly invocation_id: string;
  readonly conversation_id: string;
  readonly turn_id: string;
  readonly event: StopEvent;
  readonly model: ModelIdentity;
  readonly handlers: readonly (readonly [string, string])[];
}
export type Status = StopHandlerStatus;
export type Outcome = {
  readonly state: 'completed';
  readonly status: Status;
  readonly system_message: string | null;
} | {
  readonly state: 'canceled' | 'not_started';
};
export const Outcome = {
  from(output: StopHandlerOutput): Outcome {
    return {
      state: 'completed',
      status: structuredClone(output.status),
      system_message: output.system_message,
    };
  },
};
const StatusSerde = defineSerde<Status>({
  kind: 'enum',
  tag: 'kind',
  variants: [
    {
      name: 'completed',
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: 'failed',
      shape: {
        kind: 'struct',
        denyUnknown: false,
        fields: { diagnostic: { shape: { kind: 'string' } } },
      },
    },
    {
      name: 'stopped',
      shape: {
        kind: 'struct',
        denyUnknown: false,
        fields: { reason: { shape: { kind: 'option', item: { kind: 'string' } } } },
      },
    },
    {
      name: 'blocked',
      shape: {
        kind: 'struct',
        denyUnknown: false,
        fields: { feedback: { shape: { kind: 'string' } } },
      },
    },
  ],
});
export const OutcomeSerde = defineSerde<Outcome>({
  kind: 'enum',
  tag: 'state',
  variants: [
    {
      name: 'completed',
      shape: {
        kind: 'struct',
        denyUnknown: false,
        fields: {
          status: { shape: StatusSerde.shape },
          system_message: { shape: { kind: 'option', item: { kind: 'string' } } },
        },
      },
    },
    {
      name: 'canceled',
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: 'not_started',
      shape: { kind: 'unit' },
      unit: true,
    },
  ],
});

export interface Finished {
  readonly canceled: boolean;
  readonly outcomes: readonly (readonly [string, string, Outcome])[];
}

export interface Recorded {
  readonly admission: Admission;
  readonly boundary_seq: bigint;
  readonly finished: Finished | null;
}

function invalid(): never {
  throw new Error('InvalidQuery');
}
const eventName = (event: StopEvent): string => event === 'stop' ? 'stop' : 'subagent_stop';
const uuid = (value: unknown): string => {
  try {
    const id = stringifyUuid(parseUuid(String(value)));
    if (isNilUuid(id))
      invalid();
    return id;
  } catch {
    return invalid();
  }
};

export class SqliteStopHookAudit {
  readonly db: Database;
  constructor(db: Database | Connection) {
    this.db = db instanceof Database ? db : Database.forCompatibilityFixture(db);
  }
  belongsTo(service: AgentSessionService): boolean {
    return service.ownsData(this.db) && this.db.logged();
  }
  private async transaction<T>(immediate: boolean, body: (db: Connection) => Promise<T>): Promise<T> {
    let guard;
    try {
      guard = await this.db.lock();
    } catch {
      return invalid();
    }
    const db = guard.raw;
    try {
      try {
        await db.exec(immediate ? 'BEGIN IMMEDIATE' : 'BEGIN DEFERRED');
      } catch (cause) {
        if (db.inTransaction)
          guard.requireRecovery();
        throw cause;
      }
      let value: T;
      try {
        value = await body(db);
      } catch (cause) {
        let unknown = false;
        try {
          await db.exec('ROLLBACK');
          unknown = db.inTransaction;
        } catch {
          unknown = true;
        }
        if (unknown)
          guard.requireRecovery();
        throw cause;
      }
      try {
        await db.exec('COMMIT');
      } catch (cause) {
        if (db.inTransaction) {
          try {
            await db.exec('ROLLBACK');
          } catch { }
        }
        guard.requireRecovery();
        throw cause;
      }
      if (db.inTransaction) {
        guard.requireRecovery();
        invalid();
      }
      return value;
    } finally {
      await guard.close();
    }
  }
  admit(admission: Admission, at: bigint): Promise<void> {
    return this.transaction(true, db => admit(db, admission, at));
  }
  finish(admission: Admission, result: Finished, at: bigint): Promise<void> {
    return this.transaction(true, db => finish(db, admission, result, at));
  }
  read(conversation: string, invocation: string): Promise<Recorded | null> {
    return this.transaction(false, db => read(db, conversation, invocation));
  }
  readActive(conversation: string, invocation: string): Promise<Recorded | null> {
    return this.transaction(false, db => readActive(db, conversation, invocation));
  }
}

export async function readActive(db: Connection, conversation: string, invocation: string): Promise<Recorded | null> {
  const recorded = await read(db, conversation, invocation);
  if (recorded === null)
    return null;
  if (recorded.boundary_seq > await active(db, recorded.admission))
    invalid();
  return recorded;
}

export async function validatePromptSource(db: Connection, event: AgentEvent, history: ConversationProjection, unmaterializedModelStarts: readonly (readonly [string, bigint])[]): Promise<void> {
  const payload = event.payload();
  if (payload.type !== 'itemAccepted' || payload.kind.type !== 'hookPrompt') {
    return;
  }
  const conversation = event.conversationId(), invocation = payload.kind.invocationId;
  let recorded;
  try {
    recorded = await read(db, conversation, invocation);
  } catch {
    throw new JournalError('Unavailable');
  }
  if (recorded === null || recorded.admission.turn_id !== payload.turnId || recorded.boundary_seq >= event.seq() || history.activeTurn() !== payload.turnId || !ownedValueEqual(history.turn(payload.turnId)?.model, recorded.admission.model)) {
    throw new JournalError('InvalidInput');
  }
  let stale;
  try {
    stale = (await db.get("select exists(select 1 from agent_journal_records where conversation_id=?1 and ordinal>=?2 and ordinal<?3 and json_extract(payload_json,'$.payload.type')='modelRequestStarted' and json_extract(payload_json,'$.payload.turnId')=?4) as present", [conversation, recorded.boundary_seq, event.seq() - 1n, payload.turnId]))?.present;
  } catch {
    throw new JournalError('Unavailable');
  }
  if (stale || unmaterializedModelStarts.some(([turn, seq]) => turn === payload.turnId && seq > recorded.boundary_seq && seq < event.seq())) {
    throw new JournalError('InvalidInput');
  }
  const resolution = StopResolution.fromRecorded(recorded);
  if (resolution?.kind !== 'FollowUp')
    throw new JournalError('InvalidInput');
  const fragments = payload.kind.fragments;
  if (resolution.parts.length !== fragments.length || resolution.parts.some((part, index) => part.run_id !== fragments[index]?.runId || part.input_text !== fragments[index]?.inputText)) {
    throw new JournalError('InvalidInput');
  }
  let consumed;
  try {
    consumed = (await db.get("select exists(select 1 from agent_journal_records where conversation_id=?1 and json_extract(payload_json,'$.payload.type')='itemAccepted' and json_extract(payload_json,'$.payload.kind.type')='hookPrompt' and json_extract(payload_json,'$.payload.kind.invocationId')=?2) as present", [conversation, invocation]))?.present;
  } catch {
    throw new JournalError('Unavailable');
  }
  if (consumed)
    throw new JournalError('InvalidInput');
}

export async function read(db: Connection, conversation: string, invocation: string): Promise<Recorded | null> {
  if (!db.inTransaction || isNilUuid(conversation) || isNilUuid(invocation)) {
    invalid();
  }
  const row = await db.get('select conversation_id,turn_id,event_name,model_json,boundary_seq from agent_stop_hook_admissions where invocation_id=?1 and conversation_id=?2', [invocation, conversation]);
  if (row === undefined)
    return null;
  const event: StopEvent = row.event_name === 'stop' ? 'stop' : row.event_name === 'subagent_stop' ? 'subagentStop' : invalid();
  let model;
  try {
    model = ModelIdentitySerde.decode(Buffer.from(String(row.model_json)));
  } catch {
    return invalid();
  }
  const handlers: (readonly [string, string])[] = [];
  const admission: Admission = {
    invocation_id: invocation,
    conversation_id: uuid(row.conversation_id),
    turn_id: uuid(row.turn_id),
    event,
    model,
    handlers,
  };
  const finishRow = await db.get('select canceled from agent_stop_hook_finishes where invocation_id=?1', [invocation]);
  const canceled = finishRow === undefined ? null : Boolean(finishRow.canceled);
  const outcomes: (readonly [string, string, Outcome])[] = [];
  const rows = await db.all('select h.ordinal,h.handler_id,h.run_id,r.outcome_json from agent_stop_hook_handlers h left join agent_stop_hook_results r on r.invocation_id=h.invocation_id and r.ordinal=h.ordinal and r.run_id=h.run_id where h.invocation_id=?1 order by h.ordinal', [invocation]);
  for (const handlerRow of rows) {
    if (BigInt(handlerRow.ordinal as bigint) !== BigInt(handlers.length) || handlers.length >= 32) {
      invalid();
    }
    const handler = uuid(handlerRow.handler_id), run = uuid(handlerRow.run_id);
    handlers.push([handler, run]);
    if (canceled !== null && handlerRow.outcome_json !== null) {
      let outcome;
      try {
        outcome = OutcomeSerde.decode(Buffer.from(String(handlerRow.outcome_json)));
      } catch {
        return invalid();
      }
      if (!canceled && outcome.state !== 'completed' || outcome.state === 'completed' && outcome.status.kind === 'blocked' && rustTrim(outcome.status.feedback) === '') {
        invalid();
      }
      outcomes.push([handler, run, outcome]);
    } else if (canceled !== null || handlerRow.outcome_json !== null)
      invalid();
  }
  if (handlers.length === 0)
    invalid();
  return {
    admission,
    boundary_seq: BigInt(row.boundary_seq as bigint),
    finished: canceled === null ? null : { canceled, outcomes },
  };
}

async function active(db: Connection, admission: Admission): Promise<bigint> {
  if (!db.inTransaction || [admission.invocation_id, admission.conversation_id, admission.turn_id].some(isNilUuid)) {
    invalid();
  }
  let history;
  try {
    history = await readProjection(db, admission.conversation_id);
  } catch {
    return invalid();
  }
  const row = await db.get('select durable_count,archived from agent_conversations where id=?1', [admission.conversation_id]);
  if (row === undefined)
    throw new Error('QueryReturnedNoRows');
  const count = BigInt(row.durable_count as bigint);
  if (row.archived || history.activeTurn() !== admission.turn_id || history.seq() !== count || !ownedValueEqual(history.turn(admission.turn_id)?.model, admission.model)) {
    invalid();
  }
  return count;
}

export async function admit(db: Connection, admission: Admission, at: bigint): Promise<void> {
  const boundary = await active(db, admission);
  const handlers = new Set<string>();
  const runs = new Set<string>();
  if (at < 0n || admission.handlers.length === 0 || admission.handlers.length > 32 || admission.handlers.some(([handler, run]) => {
    if (isNilUuid(handler) || isNilUuid(run) || handlers.has(handler) || runs.has(run)) {
      return true;
    }
    handlers.add(handler);
    runs.add(run);
    return false;
  })) {
    invalid();
  }
  let model;
  try {
    model = new TextDecoder().decode(ModelIdentitySerde.encode(admission.model));
  } catch {
    return invalid();
  }
  if (utf8Length(model) > 16384n || boundary > 0x7fffffffffffffffn)
    invalid();
  await db.run('insert into agent_stop_hook_admissions(invocation_id,conversation_id,turn_id,event_name,model_json,boundary_seq,admitted_at_ms) values(?1,?2,?3,?4,?5,?6,?7)', [
    admission.invocation_id,
    admission.conversation_id,
    admission.turn_id,
    eventName(admission.event),
    model,
    boundary,
    at,
  ]);
  for (const [ordinal, [handler, run]] of admission.handlers.entries()) {
    await db.run('insert into agent_stop_hook_handlers(invocation_id,ordinal,handler_id,run_id) values(?1,?2,?3,?4)', [admission.invocation_id, ordinal, handler, run]);
  }
}

export async function finish(db: Connection, admission: Admission, result: Finished, at: bigint): Promise<void> {
  await active(db, admission);
  if (at < 0n || result.outcomes.length !== admission.handlers.length || result.outcomes.some(([handler, run, outcome], index) => !ownedValueEqual([handler, run], admission.handlers[index]) || !result.canceled && outcome.state !== 'completed' || outcome.state === 'completed' && outcome.status.kind === 'blocked' && rustTrim(outcome.status.feedback) === '')) {
    invalid();
  }
  const stored = await db.get('select conversation_id,turn_id,event_name,model_json from agent_stop_hook_admissions where invocation_id=?1', [admission.invocation_id]);
  let model;
  try {
    model = new TextDecoder().decode(ModelIdentitySerde.encode(admission.model));
  } catch {
    return invalid();
  }
  if (stored === undefined || stored.conversation_id !== admission.conversation_id || stored.turn_id !== admission.turn_id || stored.event_name !== eventName(admission.event) || stored.model_json !== model) {
    invalid();
  }
  const identities = await db.all('select handler_id,run_id from agent_stop_hook_handlers where invocation_id=?1 order by ordinal', [admission.invocation_id]);
  if (identities.length !== admission.handlers.length || identities.some((row, index) => !ownedValueEqual([row.handler_id, row.run_id], admission.handlers[index]))) {
    invalid();
  }
  for (const [ordinal, [, run, outcome]] of result.outcomes.entries()) {
    let encoded;
    try {
      encoded = new TextDecoder().decode(OutcomeSerde.encode(outcome));
    } catch {
      return invalid();
    }
    await db.run('insert into agent_stop_hook_results(invocation_id,ordinal,run_id,outcome_json) values(?1,?2,?3,?4)', [admission.invocation_id, ordinal, run, encoded]);
  }
  await db.run('insert into agent_stop_hook_finishes(invocation_id,canceled,finished_at_ms) values(?1,?2,?3)', [admission.invocation_id, result.canceled ? 1 : 0, at]);
}
