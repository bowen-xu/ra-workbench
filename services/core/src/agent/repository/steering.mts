// Original repository/steering.rs, c54f796: admission and empty-queue sealing share one guarded transaction.
import { SteeringError, validateSteeringInput, type SteeringInput, type SteeringScope, type SteeringStore, type SteeringRecoveryStore } from '@research-assistant/agent-core/steering';
import { decodeAgentEvent } from '@research-assistant/agent-core/protocol';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { Database } from '../../data-interface/database.mts';
import type { Connection } from '../../storage/connection.mts';
import type { AppStore } from '../../storage/app-store.mts';
import * as resources from './steering/resources.mts';
import * as consumption from './steering/consumption.mts';
import { recoverableChecked, requireTerminal } from './steering/recovery.mts';

export { resources, consumption, requireTerminal };

export class SqliteSteeringStore implements SteeringStore, SteeringRecoveryStore {
  readonly connection: Database;
  constructor(connection: Database | Connection) {
    this.connection = connection instanceof Database ? connection : Database.forCompatibilityFixture(connection);
  }
  static async reconcileStartup(store: AppStore): Promise<void> {
    const guard = await store.sharedAgentConnection().lock();
    try {
      await SqliteSteeringStore.discardUnconsumedOnStartup(guard.raw);
    } catch {
      throw new SteeringError('Unavailable');
    } finally {
      await guard.close();
    }
  }
  async run<Value>(operation: (db: Connection) => Promise<Value>): Promise<Value> {
    return this.runWithBehavior('IMMEDIATE', operation);
  }
  async runWithBehavior<Value>(behavior: 'IMMEDIATE' | 'DEFERRED', operation: (db: Connection) => Promise<Value>): Promise<Value> {
    let guard;
    try {
      guard = await this.connection.lock();
    } catch {
      throw new SteeringError('Unavailable');
    }
    const db = guard.raw;
    try {
      try {
        await db.exec('BEGIN ' + behavior);
      } catch {
        if (db.inTransaction)
          guard.requireRecovery();
        throw new SteeringError('Unavailable');
      }
      let value: Value;
      try {
        value = await operation(db);
      } catch (error) {
        let unknown = false;
        try {
          await db.exec('ROLLBACK');
          unknown = db.inTransaction;
        } catch {
          unknown = true;
        }
        if (unknown) {
          guard.requireRecovery();
          throw new SteeringError('Unavailable');
        }
        throw error;
      }
      try {
        await db.exec('COMMIT');
      } catch {
        if (db.inTransaction) {
          try {
            await db.exec('ROLLBACK');
          } catch { }
        }
        guard.requireRecovery();
        throw new SteeringError('Unavailable');
      }
      if (db.inTransaction) {
        guard.requireRecovery();
        throw new SteeringError('Unavailable');
      }
      return value;
    } finally {
      await guard.close();
    }
  }
  static async discardUnconsumedOnStartup(db: Connection): Promise<void> {
    try {
      const hasAny = await db.get('select 1 as present from agent_steering_inputs limit 1');
      if (hasAny === undefined)
        return;
      await db.exec('BEGIN IMMEDIATE');
      await db.run(`delete from agent_steering_inputs
        where not exists (
          select 1
          from agent_submissions s
          join agent_items i on i.conversation_id = s.conversation_id
          where s.turn_id = agent_steering_inputs.turn_id
            and json_extract(i.payload_json,'$.payload.itemId') = agent_steering_inputs.input_id
        )
        and (
          exists (select 1 from agent_submissions s where s.turn_id = agent_steering_inputs.turn_id)
          or not exists (
            select 1 from agent_items i
            where json_extract(i.payload_json,'$.payload.itemId') = agent_steering_inputs.input_id
          )
        )`);
      await db.exec('COMMIT');
    } catch {
      try {
        await db.exec('ROLLBACK');
      } catch { }
      throw new SteeringError('Unavailable');
    }
  }
  enqueueChecked(input: SteeringInput, check: (db: Connection) => Promise<void>): Promise<void> {
    return this.enqueueWithResources(input, check, async () => { });
  }
  async enqueueWithResources(input: SteeringInput, check: (db: Connection) => Promise<void>, prepare: (db: Connection, input: SteeringInput) => Promise<SteeringInput | void>): Promise<void> {
    validateSteeringInput(input);
    await this.run(async (db) => {
      await check(db);
      let existing;
      try {
        existing = await db.get('select s.conversation_id, i.turn_id, i.text from agent_steering_inputs i join agent_submissions s on s.turn_id=i.turn_id where i.input_id=?1', [input.input_id]);
      } catch {
        throw new SteeringError('Unavailable');
      }
      if (existing !== undefined) {
        if (existing.conversation_id === input.scope.conversation_id && existing.turn_id === input.scope.turn_id && existing.text === input.text && ownedValueEqual((await resources.read(db, input.input_id))[0], input.user_input)) {
          return;
        }
        throw new SteeringError('Conflict');
      }
      await requireActive(db, input.scope);
      await ensureGate(db, input.scope);
      let state;
      try {
        state = await db.get('select sealed, (select count(*) from agent_steering_inputs where turn_id=?1) as count from agent_steering_gates where turn_id=?1', [input.scope.turn_id]);
      } catch {
        throw new SteeringError('Unavailable');
      }
      if (state?.sealed)
        throw new SteeringError('Closed');
      const count = BigInt(state?.count as bigint);
      if (count >= 64n)
        throw new SteeringError('Capacity');
      input = await prepare(db, input) ?? input;
      validateSteeringInput(input);
      try {
        await db.run('insert into agent_steering_inputs(input_id,turn_id,ordinal,text) values(?1,?2,?3,?4)', [input.input_id, input.scope.turn_id, count, input.text]);
      } catch {
        throw new SteeringError('Unavailable');
      }
      await resources.insert(db, input);
    });
  }
  enqueue(input: SteeringInput): Promise<void> {
    return this.enqueueChecked(input, async () => { });
  }
  sealForStop(scope: SteeringScope): Promise<void> {
    return this.run(async (db) => {
      await requireActive(db, scope);
      await ensureGate(db, scope);
      try {
        await db.run('update agent_steering_gates set sealed=1 where turn_id=?1', [scope.turn_id]);
      } catch {
        throw new SteeringError('Unavailable');
      }
    });
  }
  pending(scope: SteeringScope, finishIfEmpty: boolean): Promise<SteeringInput[]> {
    return this.runWithBehavior(finishIfEmpty ? 'IMMEDIATE' : 'DEFERRED', async (db) => {
      await requireActive(db, scope);
      if (finishIfEmpty)
        await ensureGate(db, scope);
      let rows;
      try {
        rows = await db.all('select input_id,text from agent_steering_inputs where turn_id=?1 order by ordinal', [scope.turn_id]);
      } catch {
        throw new SteeringError('Unavailable');
      }
      const inputs: SteeringInput[] = [];
      for (const row of rows) {
        const input = await resources.input(db, scope, String(row.input_id), String(row.text));
        validateSteeringInput(input);
        if (!await consumption.isConsumed(db, input))
          inputs.push(input);
      }
      if (inputs.length === 0 && finishIfEmpty) {
        try {
          await db.run('update agent_steering_gates set sealed=1 where turn_id=?1', [scope.turn_id]);
        } catch {
          throw new SteeringError('Unavailable');
        }
      }
      return inputs;
    });
  }
  recoverableChecked(scope: SteeringScope, check: (db: Connection) => Promise<void>): Promise<SteeringInput[]> {
    return recoverableChecked(this, scope, check);
  }
  recoverable(scope: SteeringScope): Promise<SteeringInput[]> {
    return this.recoverableChecked(scope, async () => { });
  }
}

async function ensureGate(db: Connection, scope: SteeringScope): Promise<void> {
  try {
    await db.run('insert or ignore into agent_steering_gates(turn_id) values(?1)', [scope.turn_id]);
  } catch {
    throw new SteeringError('Unavailable');
  }
}

export async function requireActive(db: Connection, scope: SteeringScope): Promise<void> {
  let admitted, current;
  try {
    admitted = (await db.get('select exists(select 1 from agent_submissions s join agent_conversations c on c.id=s.conversation_id where s.turn_id=?1 and s.conversation_id=?2 and c.archived=0) as present', [scope.turn_id, scope.conversation_id]))?.present;
    current = await db.get("select payload_json from agent_items where conversation_id=?1 and json_extract(payload_json,'$.payload.type') in ('turnStarted','turnFinished') order by ordinal desc limit 1", [scope.conversation_id]);
  } catch {
    throw new SteeringError('Unavailable');
  }
  let event;
  try {
    event = current === undefined ? null : decodeAgentEvent(String(current.payload_json));
  } catch {
    event = null;
  }
  const payload = event?.payload();
  if (event !== null && admitted && event.conversationId() === scope.conversation_id && payload?.type === 'turnStarted' && payload.turnId !== scope.turn_id) {
    throw new SteeringError('ExpectedTurnMismatch', { actualTurnId: payload.turnId });
  }
  if (!admitted || event === null || event.conversationId() !== scope.conversation_id || payload?.type !== 'turnStarted' || payload.turnId !== scope.turn_id) {
    throw new SteeringError('Closed');
  }
  if (payload.taskKind !== 'regular') {
    throw new SteeringError('NotSteerable', { taskKind: payload.taskKind });
  }
}
