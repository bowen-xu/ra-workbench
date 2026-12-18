import { normalizeUuid } from '@research-assistant/workbench-backend-sdk/serde';
import {
  SteeringError,
  type SteeringInput,
  type SteeringScope,
} from '@research-assistant/agent-core/steering';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { Connection } from '../../storage/connection.mts';
import type { AppStore } from '../../storage/index.mts';
import { SqliteSteeringStore } from '../repository/steering.mts';
import { read as readSubmission } from '../repository/submissions.mts';
import * as skillsSteering from '../skills/steering.mts';

export interface SteeringScopeAdapter {
  /** Checks inside the steering SQLite transaction that the conversation is still bound to the active target resource. */
  checkBinding(db: Connection): Promise<void>;
  /** Classifies an error thrown by `checkBinding` into `'Closed'` (when unbound) vs `'Unavailable'`. */
  isUnboundError(cause: unknown): boolean;
  /** Validates that the saved `SubmissionRecord` of the active turn matches the target scope. */
  validateSubmissionRecord(record: SubmissionRecord): void;
}

/** Verifies inside a steering SQLite transaction that the conversation binding, turn submission request ID, and saved `SubmissionRecord` scope are intact. */
export async function verifyTurnSubmissionScope(
  db: Connection,
  steering: SteeringScope,
  adapter: SteeringScopeAdapter,
  turnLookupSql = 'select request_id from agent_submissions where conversation_id=?1 and turn_id=?2',
): Promise<void> {
  try {
    await adapter.checkBinding(db);
  } catch (cause) {
    if (cause instanceof SteeringError) {
      throw cause;
    }
    throw new SteeringError(adapter.isUnboundError(cause) ? 'Closed' : 'Unavailable');
  }

  let rawRequestId: string;
  try {
    const row = await db.get(turnLookupSql, [steering.conversation_id, steering.turn_id]);
    if (row === undefined) {
      throw new SteeringError('Closed');
    }
    if (typeof row.request_id !== 'string') {
      throw new SteeringError('Unavailable');
    }
    rawRequestId = row.request_id;
  } catch (cause) {
    if (cause instanceof SteeringError) {
      throw cause;
    }
    throw new SteeringError('Unavailable');
  }

  let requestId: string;
  try {
    requestId = normalizeUuid(rawRequestId);
  } catch {
    throw new SteeringError('Invalid');
  }

  let record: SubmissionRecord | null;
  try {
    record = await readSubmission(db, steering.conversation_id, requestId);
  } catch {
    throw new SteeringError('Unavailable');
  }
  if (record === null) {
    throw new SteeringError('Closed');
  }

  try {
    adapter.validateSubmissionRecord(record);
  } catch {
    throw new SteeringError('Closed');
  }
}

/** Confirms skill resources and enqueues a steering input through `SqliteSteeringStore` with atomic scope verification. */
export async function enqueueScopedSteering(
  store: AppStore,
  input: SteeringInput,
  adapter: SteeringScopeAdapter,
  turnLookupSql?: string,
): ReturnType<SqliteSteeringStore['enqueueWithResources']> {
  const confirmed = await skillsSteering.confirmSkillResources(store, input);
  return new SqliteSteeringStore(store.sharedAgentConnection()).enqueueWithResources(
    input,
    db => verifyTurnSubmissionScope(db, input.scope, adapter, turnLookupSql),
    (db, nextInput) => skillsSteering.prepare(db, store, nextInput, confirmed),
  );
}

/** Recovers unconsumed steering inputs for `scope` after verifying the binding and turn submission scope inside the transaction. */
export async function recoverScopedSteering(
  store: AppStore,
  scope: SteeringScope,
  adapter: SteeringScopeAdapter,
  turnLookupSql?: string,
): ReturnType<SqliteSteeringStore['recoverableChecked']> {
  return new SqliteSteeringStore(store.sharedAgentConnection()).recoverableChecked(scope, db =>
    verifyTurnSubmissionScope(db, scope, adapter, turnLookupSql),
  );
}
