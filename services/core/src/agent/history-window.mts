import { isNilUuid } from '@research-assistant/agent-core/primitives';
import { encodeAgentEvent } from '@research-assistant/agent-core/protocol';
import type { ConversationId } from '@research-assistant/agent-core/conversation';
import {
  applyAgentEvents,
  createAgentConversationProjection,
  decodeAgentEvent as decodeSdkAgentEvent,
  type AgentAttemptProjection,
  type AgentEvent as SdkAgentEvent,
  type AgentItemProjection,
  type AgentTurnProjection,
} from '@research-assistant/core/agent';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { parse as parseUuid, stringify as stringifyUuid } from '../runtime/uuid.mts';
import {
  findTurnIdForItemIn,
  JournalError,
  readCompressedTurnRangeEventsIn,
  readTurnIndexIn,
  type IndexedTurnSpan,
} from './repository/journal.mts';
import type { AgentSessionService } from './service.mts';
import { SessionCommandError } from './session-commands.mts';

export interface HistoryWindowRequest {
  readonly conversationId: string;
  readonly limitTurns?: number | null;
  readonly beforeTurnIndex?: number | null;
  readonly expectedEpoch?: string | null;
  readonly targetTurnId?: string | null;
  readonly targetItemId?: string | null;
}

export const HistoryWindowRequestSerde = defineSerde<HistoryWindowRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    limitTurns: { shape: { kind: 'option', item: { kind: 'u32' } }, default: null },
    beforeTurnIndex: { shape: { kind: 'option', item: { kind: 'u32' } }, default: null },
    expectedEpoch: { shape: { kind: 'option', item: { kind: 'uuid' } }, default: null },
    targetTurnId: { shape: { kind: 'option', item: { kind: 'uuid' } }, default: null },
    targetItemId: { shape: { kind: 'option', item: { kind: 'uuid' } }, default: null },
  },
});

export interface SerializedAgentChildCreationIntent {
  readonly childId: string;
  readonly operationId: string;
  readonly submissionRequestId?: string;
  readonly binding: { readonly kind: string; readonly resourceId: string };
}

export interface SerializedAgentItemProjection {
  readonly kind: AgentItemProjection['kind'];
  readonly createdSeq?: number;
  readonly createdAtMs?: number;
  readonly phase?: AgentItemProjection['phase'];
  readonly nativePhase?: AgentItemProjection['nativePhase'];
  readonly source?: AgentItemProjection['source'];
  readonly attemptId?: string;
  readonly accepted?: boolean;
  readonly text: string;
  readonly reasoningSummaryDraft?: Readonly<Record<string, string>>;
  readonly completed: boolean;
  readonly interrupted: boolean;
}

export interface SerializedAgentTurnProjection {
  readonly turnId: string;
  readonly failure?: AgentTurnProjection['failure'];
  readonly taskKind?: AgentTurnProjection['taskKind'];
  readonly contextSnapshotId: string;
  readonly model: AgentTurnProjection['model'];
  readonly startedAtMs?: number;
  readonly finishedAtMs?: number;
  readonly phase: AgentTurnProjection['phase'];
  readonly outcome: AgentTurnProjection['outcome'];
  readonly itemOrder: readonly string[];
  readonly orderedOutputItems?: readonly string[];
  readonly items: Readonly<Record<string, SerializedAgentItemProjection>>;
  readonly pendingToolReceipts?: readonly string[];
  readonly childCreationIntents?: Readonly<Record<string, SerializedAgentChildCreationIntent>>;
  readonly attemptOrder: readonly string[];
  readonly attempts: Readonly<Record<string, AgentAttemptProjection>>;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
}

export interface HistoryWindowResponse {
  readonly schemaVersion: 1;
  readonly conversationId: string;
  readonly watermark: number;
  readonly epoch: string;
  readonly totalTurns: number;
  readonly startTurnIndex: number;
  readonly endTurnIndex: number;
  readonly hasEarlierTurns: boolean;
  readonly activeTurn: string | null;
  readonly turns: readonly SerializedAgentTurnProjection[];
  readonly rolledBackTurnIds?: readonly string[];
  readonly rolledBackItemIds?: readonly string[];
}

export const HistoryWindowResponseSerde = defineSerde<HistoryWindowResponse>({
  kind: 'custom',
  read() {
    throw new Error('history window response is serialize-only');
  },
  write(value) {
    return value as unknown as JsonValue;
  },
});

const DEFAULT_LIMIT_TURNS = 12;
const MAX_LIMIT_TURNS = 256;

function mergeContiguousSpans(spans: readonly IndexedTurnSpan[]): Array<{ start: bigint; end: bigint }> {
  const segments: Array<{ start: bigint; end: bigint }> = [];
  for (const span of spans) {
    const previous = segments.at(-1);
    if (previous !== undefined && span.startOrdinal === previous.end + 1n) {
      previous.end = span.endOrdinal;
    } else {
      segments.push({ start: span.startOrdinal, end: span.endOrdinal });
    }
  }
  return segments;
}

function mapJournalError(cause: unknown): SessionCommandError {
  if (cause instanceof SessionCommandError) {
    return cause;
  }
  if (cause instanceof JournalError) {
    switch (cause.code) {
      case 'NotFound':
        return new SessionCommandError('NotFound');
      case 'Corrupt':
        return new SessionCommandError('Corrupt');
      case 'InvalidInput':
        return new SessionCommandError('InvalidInput');
      default:
        return new SessionCommandError('Unavailable');
    }
  }
  return new SessionCommandError('Unavailable');
}

function serializeItem(
  item: AgentItemProjection,
  syntheticToRealSeq: ReadonlyMap<number, number>,
): SerializedAgentItemProjection {
  const realCreatedSeq = item.createdSeq !== undefined
    ? (syntheticToRealSeq.get(item.createdSeq) ?? item.createdSeq)
    : undefined;
  let reasoningSummaryDraft: Record<string, string> | undefined;
  if (item.reasoningSummaryDraft !== undefined) {
    reasoningSummaryDraft = {};
    for (const [key, value] of item.reasoningSummaryDraft) {
      reasoningSummaryDraft[key] = value;
    }
  }
  return {
    kind: item.kind,
    ...(realCreatedSeq !== undefined ? { createdSeq: realCreatedSeq } : {}),
    ...(item.createdAtMs !== undefined ? { createdAtMs: item.createdAtMs } : {}),
    ...(item.phase !== undefined ? { phase: item.phase } : {}),
    ...(item.nativePhase !== undefined ? { nativePhase: item.nativePhase } : {}),
    ...(item.source !== undefined ? { source: item.source } : {}),
    ...(item.attemptId !== undefined ? { attemptId: item.attemptId } : {}),
    ...(item.accepted !== undefined ? { accepted: item.accepted } : {}),
    text: item.text,
    ...(reasoningSummaryDraft !== undefined ? { reasoningSummaryDraft } : {}),
    completed: item.completed,
    interrupted: item.interrupted,
  };
}

function serializeAttempt(
  attempt: AgentAttemptProjection,
  syntheticToRealSeq: ReadonlyMap<number, number>,
): AgentAttemptProjection {
  const realFailedSeq = attempt.failedSeq !== undefined
    ? (syntheticToRealSeq.get(attempt.failedSeq) ?? attempt.failedSeq)
    : undefined;
  return {
    ...(attempt.interleavedToolResults !== undefined ? { interleavedToolResults: attempt.interleavedToolResults } : {}),
    ...(attempt.hasOutput !== undefined ? { hasOutput: attempt.hasOutput } : {}),
    ...(realFailedSeq !== undefined ? { failedSeq: realFailedSeq } : {}),
    requestedModel: attempt.requestedModel,
    actualModel: attempt.actualModel,
    responseId: attempt.responseId,
    outcome: attempt.outcome,
    inputTokens: attempt.inputTokens,
    outputTokens: attempt.outputTokens,
    error: attempt.error,
    retryable: attempt.retryable,
    failureCategory: attempt.failureCategory,
  };
}

function serializeTurn(
  turnId: string,
  turn: AgentTurnProjection,
  syntheticToRealSeq: ReadonlyMap<number, number>,
): SerializedAgentTurnProjection {
  const items: Record<string, SerializedAgentItemProjection> = {};
  for (const [itemId, item] of turn.items) {
    items[itemId] = serializeItem(item, syntheticToRealSeq);
  }
  const attempts: Record<string, AgentAttemptProjection> = {};
  for (const [attemptId, attempt] of turn.attempts) {
    attempts[attemptId] = serializeAttempt(attempt, syntheticToRealSeq);
  }
  let childCreationIntents: Record<string, SerializedAgentChildCreationIntent> | undefined;
  if (turn.childCreationIntents !== undefined && turn.childCreationIntents.size > 0) {
    childCreationIntents = {};
    for (const [callId, intent] of turn.childCreationIntents) {
      childCreationIntents[callId] = {
        childId: intent.childId,
        operationId: intent.operationId,
        ...(intent.submissionRequestId !== undefined ? { submissionRequestId: intent.submissionRequestId } : {}),
        binding: { kind: intent.binding.kind, resourceId: intent.binding.resourceId },
      };
    }
  }
  return {
    turnId,
    ...(turn.failure !== undefined ? { failure: turn.failure } : {}),
    ...(turn.taskKind !== undefined ? { taskKind: turn.taskKind } : {}),
    contextSnapshotId: turn.contextSnapshotId,
    model: turn.model,
    ...(turn.startedAtMs !== undefined ? { startedAtMs: turn.startedAtMs } : {}),
    ...(turn.finishedAtMs !== undefined ? { finishedAtMs: turn.finishedAtMs } : {}),
    phase: turn.phase,
    outcome: turn.outcome,
    itemOrder: [...turn.itemOrder],
    ...(turn.orderedOutputItems !== undefined && turn.orderedOutputItems.size > 0
      ? { orderedOutputItems: [...turn.orderedOutputItems] }
      : {}),
    items,
    ...(turn.pendingToolReceipts !== undefined && turn.pendingToolReceipts.size > 0
      ? { pendingToolReceipts: [...turn.pendingToolReceipts] }
      : {}),
    ...(childCreationIntents !== undefined ? { childCreationIntents } : {}),
    attemptOrder: [...turn.attemptOrder],
    attempts,
    inputTokens: turn.inputTokens,
    outputTokens: turn.outputTokens,
  };
}

/**
 * Zero-migration read-only tail-first / paged turn-window projection reader.
 * Reads only the requested turn window directly from `agent_journal_records` + `agent_messages`,
 * skipping completed `storedTextSlice` rows and reducing the window through the canonical
 * `@research-assistant/core/agent` `applyAgentEvents` projector so every field matches 100%.
 */
export async function agentReadHistoryWindow(
  service: AgentSessionService,
  request: HistoryWindowRequest,
): Promise<HistoryWindowResponse> {
  const conversationId = request.conversationId.toLowerCase();
  if (isNilUuid(conversationId)) {
    throw new SessionCommandError('InvalidInput');
  }
  const limitTurns = request.limitTurns ?? DEFAULT_LIMIT_TURNS;
  if (!Number.isInteger(limitTurns) || limitTurns < 1 || limitTurns > MAX_LIMIT_TURNS) {
    throw new SessionCommandError('InvalidInput');
  }
  if (request.beforeTurnIndex !== undefined && request.beforeTurnIndex !== null) {
    if (!Number.isInteger(request.beforeTurnIndex) || request.beforeTurnIndex < 0) {
      throw new SessionCommandError('InvalidInput');
    }
  }
  if (request.expectedEpoch !== undefined && request.expectedEpoch !== null && isNilUuid(request.expectedEpoch)) {
    throw new SessionCommandError('InvalidInput');
  }
  if (request.targetTurnId !== undefined && request.targetTurnId !== null && isNilUuid(request.targetTurnId)) {
    throw new SessionCommandError('InvalidInput');
  }
  if (request.targetItemId !== undefined && request.targetItemId !== null && isNilUuid(request.targetItemId)) {
    throw new SessionCommandError('InvalidInput');
  }

  const database = service.compactionDb;
  if (database === null || !database.logged()) {
    throw new SessionCommandError('Unavailable');
  }

  let epoch: string;
  let durableCount: bigint;
  let totalTurns: number;
  let startTurnIndex: number;
  let endTurnIndex: number;
  let activeTurnId: string | null;
  let rolledBackTurnIds: readonly string[];
  let rolledBackItemIds: readonly string[];
  const segmentResults: Array<{
    readonly events: readonly ReturnType<typeof decodeSdkAgentEvent>[];
    readonly completedTextBodies: ReadonlyMap<string, string>;
  }> = [];

  let guard;
  try {
    guard = await database.lock();
  } catch (cause) {
    throw new SessionCommandError('Persistence', 'data_persistence_failed', String(cause));
  }
  try {
    const db = guard.raw;
    await db.exec('BEGIN DEFERRED');
    try {
      const epochRow = await db.get('select epoch from data_runtime_state where singleton=1');
      try {
        epoch = stringifyUuid(parseUuid(String(epochRow?.epoch))).toLowerCase();
      } catch {
        throw new SessionCommandError('Corrupt');
      }
      if (isNilUuid(epoch)) {
        throw new SessionCommandError('Corrupt');
      }
      if (
        request.expectedEpoch !== undefined
        && request.expectedEpoch !== null
        && request.expectedEpoch.toLowerCase() !== epoch
      ) {
        throw new SessionCommandError('HistorySnapshotExpired');
      }

      const index = await readTurnIndexIn(db, conversationId as ConversationId);
      durableCount = index.durableCount;
      totalTurns = index.visibleTurns.length;
      activeTurnId = index.activeTurnId;
      rolledBackTurnIds = index.rolledBackTurnIds;
      rolledBackItemIds = index.rolledBackItemIds;

      if (request.beforeTurnIndex !== undefined && request.beforeTurnIndex !== null) {
        if (request.beforeTurnIndex > totalTurns) {
          throw new SessionCommandError('HistorySnapshotExpired');
        }
        endTurnIndex = request.beforeTurnIndex;
      } else {
        endTurnIndex = totalTurns;
      }

      startTurnIndex = Math.max(0, endTurnIndex - limitTurns);

      if (request.targetTurnId !== undefined && request.targetTurnId !== null) {
        const target = request.targetTurnId.toLowerCase();
        const found = index.visibleTurns.findIndex(turn => turn.turnId === target);
        if (found >= 0 && found < startTurnIndex) {
          startTurnIndex = found;
        }
      }
      if (request.targetItemId !== undefined && request.targetItemId !== null) {
        const ownerTurnId = await findTurnIdForItemIn(db, conversationId as ConversationId, request.targetItemId);
        if (ownerTurnId !== null) {
          const found = index.visibleTurns.findIndex(turn => turn.turnId === ownerTurnId);
          if (found >= 0 && found < startTurnIndex) {
            startTurnIndex = found;
          }
        }
      }

      const selectedSpans = index.visibleTurns.slice(startTurnIndex, endTurnIndex);
      const segments = mergeContiguousSpans(selectedSpans);
      for (const segment of segments) {
        const compressed = await readCompressedTurnRangeEventsIn(
          db,
          conversationId as ConversationId,
          segment.start,
          segment.end,
        );
        const decodedEvents = compressed.events.map(event =>
          decodeSdkAgentEvent(JSON.parse(Buffer.from(encodeAgentEvent(event)).toString('utf8'))),
        );
        segmentResults.push({
          events: decodedEvents,
          completedTextBodies: compressed.completedTextBodies,
        });
      }
    } catch (cause) {
      throw mapJournalError(cause);
    } finally {
      if (db.inTransaction) {
        await db.exec('ROLLBACK');
      }
    }
  } finally {
    await guard.close();
  }

  // Re-number compressed window events contiguously for `applyAgentEvents` and restore exact
  // durable sequence numbers on `createdSeq` / `failedSeq` afterwards.
  const syntheticEvents: SdkAgentEvent[] = [];
  const syntheticToRealSeq = new Map<number, number>();
  const injectedBodies = new Set<string>();
  const startedItemIds = new Set<string>();
  const hasInlineTextDelta = new Set<string>();
  let nextSyntheticSeq = 1;

  for (const segment of segmentResults) {
    for (const event of segment.events) {
      if (event.payload.type === 'itemStarted') {
        startedItemIds.add(event.payload.itemId);
      } else if (event.payload.type === 'textDelta') {
        hasInlineTextDelta.add(event.payload.itemId);
      } else if (event.payload.type === 'itemCompleted') {
        const itemId = event.payload.itemId;
        const body = segment.completedTextBodies.get(itemId);
        if (
          body !== undefined
          && body.length > 0
          && startedItemIds.has(itemId)
          && !hasInlineTextDelta.has(itemId)
          && !injectedBodies.has(itemId)
        ) {
          injectedBodies.add(itemId);
          const syntheticSeq = nextSyntheticSeq++;
          syntheticToRealSeq.set(syntheticSeq, event.seq);
          syntheticEvents.push({
            schemaVersion: 1,
            conversationId: event.conversationId,
            seq: syntheticSeq,
            timestampMs: event.timestampMs,
            requestId: event.requestId,
            payload: {
              type: 'textDelta',
              turnId: event.payload.turnId,
              itemId,
              text: body,
            },
          });
        }
      }
      const syntheticSeq = nextSyntheticSeq++;
      syntheticToRealSeq.set(syntheticSeq, event.seq);
      syntheticEvents.push({
        ...event,
        seq: syntheticSeq,
      });
    }
  }

  let projection = createAgentConversationProjection(conversationId);
  if (syntheticEvents.length > 0) {
    try {
      projection = applyAgentEvents(projection, syntheticEvents);
    } catch {
      throw new SessionCommandError('Corrupt');
    }
  }

  const turns: SerializedAgentTurnProjection[] = [];
  for (const turnId of projection.turnOrder) {
    const turn = projection.turns.get(turnId);
    if (turn !== undefined) {
      turns.push(serializeTurn(turnId, turn, syntheticToRealSeq));
    }
  }

  return {
    schemaVersion: 1,
    conversationId,
    watermark: Number(durableCount),
    epoch,
    totalTurns,
    startTurnIndex,
    endTurnIndex,
    hasEarlierTurns: startTurnIndex > 0,
    activeTurn: activeTurnId,
    turns,
    ...(rolledBackTurnIds.length > 0 ? { rolledBackTurnIds } : {}),
    ...(rolledBackItemIds.length > 0 ? { rolledBackItemIds } : {}),
  };
}
