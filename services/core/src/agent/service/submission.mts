import { StoreError } from '@research-assistant/agent-core/conversation';
import { TaskRegistryError } from '../tasks.mts';
import { TaskSettlement } from '../../data-interface/sql-immediate/task-settlement.mts';
// Original service/submission.rs, c54f796: durable admission before provider/tool work.
import { randomUUID } from 'node:crypto';
import { rustTrim, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { ConversationProjection, AgentEvent, type EventPayload, type TaskKind, type TurnOutcome } from '@research-assistant/agent-core/protocol';
import type { ConversationId } from '@research-assistant/agent-core/conversation';
import { SessionError } from '@research-assistant/agent-core/session';
import { RunError } from '@research-assistant/agent-core/runner';
import { SubmissionError, validateSubmissionInputWithImageReferences, type SubmissionStore, type SubmissionRecord } from '@research-assistant/agent-core/submission';
import { encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { AgentServiceError, nowMs, type AgentSessionService } from '../service.mts';
import type { AgentCancellation } from '../cancellation.mts';
import type { OwnedTurn } from './run.mts';

export type SubmissionAdmission = {
  kind: 'Started';
  owned: OwnedTurn;
} | {
  kind: 'AlreadyStarted';
  turn_id: string;
  outcome: TurnOutcome | null;
};

export class SubmissionRunError extends Error {
  constructor(readonly kind: 'Input' | 'Session' | 'Task' | 'RecoveryRequired' | 'HistoryChanged', readonly original?: unknown, readonly expected?: bigint, readonly actual?: bigint) {
    super(kind === 'RecoveryRequired' ? 'submission admission requires recovery' : kind === 'HistoryChanged' ? `compaction history changed from ${expected} to ${actual}` : original instanceof Error ? original.message : kind);
  }
  static from(cause: unknown): SubmissionRunError {
    if (cause instanceof SubmissionRunError)
      return cause;
    if (cause instanceof SubmissionError) {
      return new SubmissionRunError('Input', cause);
    }
    if (cause instanceof TaskRegistryError) {
      return new SubmissionRunError('Task', cause);
    }
    if (cause instanceof AgentServiceError) {
      return new SubmissionRunError('Session', cause);
    }
    if (cause instanceof SessionError) {
      return new SubmissionRunError('Session', new AgentServiceError('Session', cause));
    }
    if (cause instanceof StoreError) {
      return new SubmissionRunError('Session', new AgentServiceError('Storage', cause));
    }
    throw cause;
  }
}

interface TaskAdmission {
  kind: TaskKind;
  expected_revision: bigint | null;
}
type Begin = {
  kind: 'Started';
  history: ConversationProjection;
} | {
  kind: 'Existing';
  outcome: TurnOutcome | null;
} | {
  kind: 'Changed';
  expected: bigint;
  actual: bigint;
};
type Operation = (record: SubmissionRecord, history: ConversationProjection, signal: AgentCancellation) => Promise<void>;
const equal = ownedValueEqual;

export async function existingSubmission(this: AgentSessionService, submissions: SubmissionStore, record: SubmissionRecord): Promise<SubmissionAdmission | null> {
  try {
    const saved = await readSubmission(submissions, record.conversation_id, record.request_id);
    if (!equal(saved, record))
      throw new SubmissionError('Conflict');
    return this.existingTurn(record.conversation_id, saved, 'regular');
  } catch (cause) {
    throw SubmissionRunError.from(cause);
  }
}

export async function existingCompaction(this: AgentSessionService, submissions: SubmissionStore, record: SubmissionRecord): Promise<SubmissionAdmission | null> {
  try {
    const saved = await readSubmission(submissions, record.conversation_id, record.request_id);
    if (!equal(saved, record))
      throw new SubmissionError('Conflict');
    return this.existingTurn(record.conversation_id, saved, 'compact');
  } catch (cause) {
    throw SubmissionRunError.from(cause);
  }
}

export async function existingTurn(this: AgentSessionService, id: ConversationId, record: SubmissionRecord, taskKind: TaskKind): Promise<SubmissionAdmission | null> {
  try {
    const history = await this.open(id), turn = history.turn(record.turn_id);
    if (turn && turn.taskKind !== taskKind)
      throw new SubmissionError('Conflict');
    return turn ? {
      kind: 'AlreadyStarted',
      turn_id: record.turn_id,
      outcome: turn.outcome,
    } : null;
  } catch (cause) {
    throw SubmissionRunError.from(cause);
  }
}

export function startSubmission(this: AgentSessionService, submissions: SubmissionStore, id: ConversationId, requestId: string, operation: Operation): Promise<SubmissionAdmission> {
  return this.startSubmissionTask(submissions, id, requestId, { kind: 'regular', expected_revision: null }, operation);
}

export function startCompactSubmission(this: AgentSessionService, submissions: SubmissionStore, id: ConversationId, requestId: string, expected: bigint, operation: Operation): Promise<SubmissionAdmission> {
  return this.startSubmissionTask(submissions, id, requestId, { kind: 'compact', expected_revision: expected }, operation);
}

export async function startSubmissionTask(this: AgentSessionService, submissions: SubmissionStore, id: ConversationId, requestId: string, admission: TaskAdmission, operation: Operation): Promise<SubmissionAdmission> {
  try {
    const record = await readSubmission(submissions, id, requestId);
    const existing = await this.existingTurn(id, record, admission.kind);
    if (existing !== null)
      return existing;
    const turnId = record.turn_id;
    const claim = { value: false };
    const settlement = admission.kind === 'regular' ? new TaskSettlement(record.conversation_id, record.request_id, turnId) : null;
    let resolve!: (notice: {
      kind: 'Started';
    } | {
      kind: 'Existing';
      outcome: TurnOutcome | null;
    }) => void;
    let reject!: (cause: unknown) => void;
    const notice = new Promise<{
      kind: 'Started';
    } | {
      kind: 'Existing';
      outcome: TurnOutcome | null;
    }>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    const owned = this.startTurnWithId(id, turnId, claim, settlement, async (_, signal) => {
      let begin: Begin;
      try {
        begin = await this.beginSubmission(id, record, admission, signal);
      } catch (cause) {
        reject(new SubmissionRunError('Session', cause));
        throw new RunError('EventSink');
      }
      if (begin.kind === 'Started') {
        claim.value = true;
        resolve({ kind: 'Started' });
        return operation(record, begin.history, signal);
      }
      if (begin.kind === 'Existing') {
        resolve(begin);
        return;
      }
      reject(new SubmissionRunError('HistoryChanged', undefined, begin.expected, begin.actual));
      throw new RunError('EventSink');
    });
    // Original oneshot sender drop: if supervisor never reaches send, the waiter must fail.
    void owned.task.wait().then(() => reject(new SubmissionRunError('RecoveryRequired')), () => reject(new SubmissionRunError('RecoveryRequired')));
    let received: Awaited<typeof notice>;
    try {
      received = await notice;
    } catch (cause) {
      // Node wakes a rejected notice before the supervisor's next cleanup poll.
      // Failed admission exposes its error only after that same owner settles.
      await owned.task.wait();
      throw cause;
    }
    return received.kind === 'Started' ? { kind: 'Started', owned } : {
      kind: 'AlreadyStarted',
      turn_id: turnId,
      outcome: received.outcome,
    };
  } catch (cause) {
    throw SubmissionRunError.from(cause);
  }
}

export async function beginSubmission(this: AgentSessionService, id: ConversationId, record: SubmissionRecord, admission: TaskAdmission, signal?: AgentCancellation): Promise<Begin> {
  try {
    using slot = this.slot(id, false);
    const guard = await slot.lock();
    try {
      await this.ensureNoLegacyImport(id);
      const session = guard.owner.value;
      if (!session)
        throw new AgentServiceError('NotOpen');
      if (session.needsRecovery() || session.projection().hasUnknownToolOutcome()) {
        throw new SessionError('RecoveryRequired');
      }
      const existing = session.projection().turn(record.turn_id);
      if (existing) {
        if (existing.taskKind !== admission.kind) {
          throw new SessionError('InvalidBatch');
        }
        return { kind: 'Existing', outcome: existing.outcome };
      }
      if (session.projection().activeTurn() !== null) {
        throw new AgentServiceError('Active');
      }
      const actual = session.projection().seq();
      if (admission.expected_revision !== null && admission.expected_revision !== actual) {
        return {
          kind: 'Changed',
          expected: admission.expected_revision,
          actual,
        };
      }
      const history = session.projection().clone();
      const turnId = record.turn_id;
      const itemId = randomUUID();
      const payloads: EventPayload[] = [{
          type: 'turnStarted',
          taskKind: admission.kind,
          turnId,
          contextSnapshotId: record.context_snapshot_id,
          model: record.input.model,
        }];
      if (admission.kind === 'regular') {
        payloads.push({
          type: 'itemStarted',
          turnId,
          itemId,
          kind: { type: 'userMessage' },
        });
        const scalars = [...record.input.text];
        for (let i = 0; i < scalars.length; i += 65536) {
          payloads.push({
            type: 'textDelta',
            turnId,
            itemId,
            text: scalars.slice(i, i + 65536).join(''),
          });
        }
        payloads.push({
          type: 'itemCompleted',
          turnId,
          itemId,
        });
      }
      const timestamp = nowMs();
      const events = payloads.map((payload, index) => {
        try {
          return AgentEvent.new(id, history.seq() + BigInt(index) + 1n, timestamp, record.request_id, payload);
        } catch {
          throw new SessionError('InvalidBatch');
        }
      });
      const receipt = await session.commit(events, signal?.signalOwner.signal);
      this.notify(id, receipt);
      return { kind: 'Started', history };
    } finally {
      guard.release();
    }
  } catch (cause) {
    if (cause instanceof SessionError)
      throw new AgentServiceError('Session', cause);
    if (cause instanceof StoreError)
      throw new AgentServiceError('Storage', cause);
    throw cause;
  }
}

export async function readSubmission(submissions: SubmissionStore, id: ConversationId, requestId: string): Promise<SubmissionRecord> {
  const record = await submissions.get(id, requestId);
  if (record.conversation_id !== id || record.request_id !== requestId) {
    throw new SubmissionError('Corrupt');
  }
  const images = rustTrim(record.input.text) === '' ? await submissions.getImageReferences(id, requestId) : [];
  validateSubmissionInputWithImageReferences(record.input, images);
  return record;
}
