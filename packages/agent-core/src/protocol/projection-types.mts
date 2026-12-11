// State declarations and Clone/Eq adapters from protocol/projection.rs, Workbench c54f796.
import type { ItemKind, AssistantMessagePhase, CanonicalItemSource, ModelIdentity, TurnOutcome, TurnPhase, FailureCategory, TaskKind } from './event.wire.mts';
import type { CreateBoundConversation } from '../conversation/catalog/mutation.mts';
import { ReasoningSummaryDraft } from './reasoning.mts';

export interface ItemProjection {
  kind: ItemKind;
  phase: AssistantMessagePhase | null;
  nativePhase: AssistantMessagePhase | null;
  source: CanonicalItemSource | null;
  accepted: boolean;
  text: string;
  reasoningDraft: ReasoningSummaryDraft | null;
  modelAttemptId: string | null;
  completed: boolean;
  interrupted: boolean;
}

export interface ModelAttemptProjection {
  interleavedToolResults: boolean;
  requestedModel: ModelIdentity;
  actualModel: ModelIdentity | null;
  responseId: string | null;
  outcome: TurnOutcome | null;
  inputTokens: bigint | null;
  outputTokens: bigint | null;
  failureCategory: FailureCategory | null;
}

export interface TurnProjection {
  taskKind: TaskKind;
  contextSnapshotId: string;
  model: ModelIdentity;
  phase: TurnPhase;
  outcome: TurnOutcome | null;
  failure: readonly [string, FailureCategory] | null;
  itemOrder: string[];
  orderedOutputItems: Set<string>;
  items: Map<string, ItemProjection>;
  pendingToolReceipts: Set<string>;
  childCreationIntents: Map<string, CreateBoundConversation>;
  childSubmissionRequests: Map<string, string>;
  inputTokens: bigint | null;
  outputTokens: bigint | null;
  attemptOrder: string[];
  attempts: Map<string, ModelAttemptProjection>;
}
/** Original private projection state, shared only with its source-relative implementation helpers. */
export interface ProjectionState {
  conversationId: string;
  seq: bigint;
  activeTurn: string | null;
  turnOrder: string[];
  turns: Map<string, TurnProjection>;
  turnStartSequences: Map<string, bigint>;
  itemSequences: Map<string, [bigint, bigint]>;
}
export type ApplyResult = 'applied' | 'alreadyApplied';

export class ProjectionError extends Error {
  readonly code: 'WrongConversation' | 'Gap' | 'InvalidTransition';
  readonly expected: bigint | undefined;
  readonly received: bigint | undefined;
  constructor(code: ProjectionError['code'], gap?: {
    expected: bigint;
    received: bigint;
  }) {
    super(code === 'WrongConversation' ? 'event belongs to another conversation'
      : code === 'Gap' ? `event gap: expected ${gap?.expected}, received ${gap?.received}` : 'invalid agent event transition');
    this.name = 'ProjectionError';
    this.code = code;
    this.expected = gap?.expected;
    this.received = gap?.received;
  }
}

export function invalidTransition(): never {
  throw new ProjectionError('InvalidTransition');
}

export function required<T>(value: T | undefined): T {
  return value === undefined ? invalidTransition() : value;
}

export function sameValue(left: unknown, right: unknown): boolean {
  if (left === right)
    return true;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') {
    return false;
  }
  if (left instanceof ReasoningSummaryDraft || right instanceof ReasoningSummaryDraft) {
    return left instanceof ReasoningSummaryDraft
      && right instanceof ReasoningSummaryDraft && sameValue([...left.parts()], [...right.parts()])
      && left.textBytes() === right.textBytes() && left.metadataBytes() === right.metadataBytes();
  }
  if (left instanceof Map || right instanceof Map) {
    return left instanceof Map && right instanceof Map
      && left.size === right.size && [...left].every(([key, value]) => right.has(key) && sameValue(value, right.get(key)));
  }
  if (left instanceof Set || right instanceof Set) {
    return left instanceof Set && right instanceof Set
      && left.size === right.size && [...left].every(value => right.has(value));
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right)
      && left.length === right.length && left.every((value, index) => sameValue(value, right[index]));
  }
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  return Object.keys(a).length === Object.keys(b).length
    && Object.keys(a).every(key => Object.hasOwn(b, key) && sameValue(a[key], b[key]));
}

export function cloneState(state: ProjectionState): ProjectionState {
  return {
    ...state,
    turnOrder: [...state.turnOrder],
    turnStartSequences: new Map(state.turnStartSequences),
    itemSequences: new Map([...state.itemSequences].map(([key, pair]) => [key, [...pair] as [bigint, bigint]])),
    turns: new Map([...state.turns].map(([id, turn]) => [
      id,
      {
        ...turn,
        model: structuredClone(turn.model),
        failure: turn.failure === null ? null : [...turn.failure],
        itemOrder: [...turn.itemOrder],
        orderedOutputItems: new Set(turn.orderedOutputItems),
        pendingToolReceipts: new Set(turn.pendingToolReceipts),
        childCreationIntents: new Map([...turn.childCreationIntents].map(([key, value]) => [key, structuredClone(value)])),
        childSubmissionRequests: new Map(turn.childSubmissionRequests),
        attemptOrder: [...turn.attemptOrder],
        attempts: new Map([...turn.attempts].map(([key, value]) => [key, structuredClone(value)])),
        items: new Map([...turn.items].map(([key, item]) => [
          key,
          {
            ...item,
            kind: structuredClone(item.kind),
            source: structuredClone(item.source),
            reasoningDraft: item.reasoningDraft?.clone() ?? null,
          },
        ])),
      },
    ])),
  };
}
