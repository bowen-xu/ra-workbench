import { SqlImmediateFailure } from '../../data-interface/sql-immediate/types.mts';
// Original service/run.rs: one registry owner covers setup, execution and reconciliation.
import { randomUUID } from 'node:crypto';
import type { ConversationId } from '@research-assistant/agent-core/conversation';
import { DurableConversation } from '@research-assistant/agent-core/session';
import { RunError, ToolOutcomeDiagnostic } from '@research-assistant/agent-core/runner';
import { ModelError } from '@research-assistant/agent-core/model';
import { AgentServiceError, freshLease, nowMs, type AgentSessionService } from '../service.mts';
import type { AgentCancellation } from '../cancellation.mts';
import type { TaskReceipt, TaskObservation, TaskCompletion } from '../tasks.mts';
import type { TaskSettlement } from '../../data-interface/sql-immediate/task-settlement.mts';

export interface OwnedTurn {
  turn_id: string;
  task: TaskReceipt;
}

export interface TurnOwnership {
  value: boolean;
}
export type TurnOperation = (turn: string, signal: AgentCancellation) => Promise<void>;

export function startOwnedTurn(this: AgentSessionService, id: ConversationId, operation: TurnOperation): OwnedTurn {
  return this.startTurnWithId(id, randomUUID(), { value: false }, null, operation);
}

export function startTurnWithId(this: AgentSessionService, id: ConversationId, turn: string, claimed: TurnOwnership, settlement: TaskSettlement | null, operation: TurnOperation): OwnedTurn {
  const runId = randomUUID();
  const task = this.taskRegistry.startWithCleanupClaimId(id, turn, claimed, runId, async (signal) => {
    if (process.platform === 'win32')
      return operation(turn, signal);
    try {
      this.processRegistry.beginTurn(id, turn);
    } catch (cause) {
      if ((cause as {
        kind: string;
      }).kind === 'Closing') {
        throw RunError.fromModel(new ModelError('Canceled'));
      }
      throw new RunError('EventSink');
    }
    // Cancellation signals children now, but durable work is polled to actual completion.
    const running = operation(turn, signal);
    let joined = false, stopFailed = false;
    const cancellation = signal.cancelled().then(() => {
      if (!joined) {
        try {
          this.processRegistry.stopTurn(id, turn);
        } catch {
          stopFailed = true;
        }
      }
    });
    try {
      await Promise.race([running, cancellation]);
      await running;
      if (stopFailed)
        throw new RunError('EventSink');
    } finally {
      joined = true;
    }
  }, async (completion) => {
    let processFailed = false;
    if (process.platform !== 'win32') {
      try {
        await this.processRegistry.finishTurn(id, turn);
      } catch {
        processFailed = true;
      }
    }
    let result: TaskCompletion;
    try {
      result = !await this.reconcileStoppedTurn(id, turn) && !processFailed ? completion : 'RecoveryRequired';
    } catch {
      result = 'RecoveryRequired';
    }
    if (result === 'RecoveryRequired' || !claimed.value) {
      return { completion: result, diagnostic: null } satisfies TaskObservation;
    }
    if (settlement !== null && this.compactionDb?.logged()) {
      try {
        await this.compactionDb.recordTaskSettlement(settlement, runId);
      } catch (cause) {
        return {
          completion: 'RecoveryRequired',
          diagnostic: settlementDiagnostic(settlement, cause),
        };
      }
    }
    return { completion: result, diagnostic: null };
  });
  return { turn_id: turn, task };
}

export async function reconcileStoppedTurn(this: AgentSessionService, id: ConversationId, turn: string): Promise<boolean> {
  let retained;
  try {
    retained = this.slot(id, false);
  } catch (cause) {
    if (cause instanceof AgentServiceError && cause.kind === 'NotOpen') {
      return false;
    }
    throw cause;
  }
  using slot = retained;
  const guard = await slot.lock();
  try {
    if (guard.owner.value?.needsRecovery()) {
      this.clearOwner(guard.owner);
      guard.owner.value = await DurableConversation.resume(this.store, freshLease(id));
    }
    const session = guard.owner.value;
    if (session === null)
      return false;
    const active = session.projection().activeTurn();
    if (active === null)
      return false;
    if (active !== turn)
      throw new AgentServiceError('Active');
    const receipt = await session.interruptRecoveredTurn(randomUUID(), nowMs());
    if (receipt !== null)
      this.notify(id, receipt);
    return true;
  } finally {
    guard.release();
  }
}

export function settlementDiagnostic(task: TaskSettlement, cause: unknown): ToolOutcomeDiagnostic | null {
  if (!(cause instanceof SqlImmediateFailure))
    return null;
  const detail = cause.diagnostic();
  if (detail === undefined)
    return null;
  try {
    return ToolOutcomeDiagnostic.tryFromValue({
      code: cause.code,
      phase: detail.phase,
      safeCause: detail.safeCause,
      conversationId: task.conversationId,
      requestId: task.requestId,
      turnId: task.turnId,
      operationId: detail.operationId,
      sqliteCode: detail.sqliteCode,
      sqliteExtendedCode: detail.sqliteExtendedCode === null ? null : BigInt(detail.sqliteExtendedCode),
    });
  } catch {
    return null;
  }
}
