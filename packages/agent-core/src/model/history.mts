// Prompt-only history reconstruction from model/history.rs, Workbench c54f796.
// Adapted from OpenAI Codex context_manager/normalize.rs, Apache-2.0, Copyright 2025 OpenAI.
import type { CompletedModelItem, ContentPart, ModelMessage, ModelOutputItem } from './types.mts';
import { validateCompletedModelItem } from './completed.mts';
import { NativeItemData, NativeItemError } from '../protocol/native-item.mts';
import type { ConversationProjection, ItemProjection } from '../protocol/projection.mts';
import { rustTrim } from '../primitives.mts';

type Contexts = ReadonlyMap<string, readonly ContentPart[]>;
type Fragments = ReadonlyMap<string, readonly string[]>;
const MESSAGES = {
  ActiveTurn: 'active history must be reconciled before preparing another turn',
  ToolOutcomeUnknown: 'tool_outcome_unknown: history requires external outcome reconciliation',
  IncompleteInput: 'history contains incomplete input or tool arguments',
  InvalidOrder: 'history cannot be represented in model message order',
} as const;

export class HistoryError extends Error {
  readonly code: keyof typeof MESSAGES | 'NativeItem';
  constructor(code: HistoryError['code'], cause?: NativeItemError) {
    super(code === 'NativeItem' ? cause?.message : MESSAGES[code], cause === undefined ? undefined : { cause });
    this.name = 'HistoryError';
    this.code = code;
  }
}
const fail = (code: keyof typeof MESSAGES): never => {
  throw new HistoryError(code);
};

export function historyToolCallId(itemId: string): string {
  return `call_${itemId.replaceAll('-', '')}`;
}

export function reconstructHistory(history: ConversationProjection): ModelMessage[] {
  return reconstructHistoryWithContext(history, new Map());
}

export function reconstructHistoryWithContext(history: ConversationProjection, contexts: Contexts): ModelMessage[] {
  return reconstructHistoryInternal(history, contexts, new Map(), new Map(), new Map(), false);
}

export function reconstructHistoryForContinuation(history: ConversationProjection, contexts: Contexts): ModelMessage[] {
  return reconstructHistoryInternal(history, contexts, new Map(), new Map(), new Map(), true);
}

export function reconstructHistoryForContinuationWithUserContext(history: ConversationProjection, contexts: Contexts, userContexts: Contexts): ModelMessage[] {
  return reconstructHistoryInternal(history, contexts, userContexts, new Map(), new Map(), true);
}

export function reconstructHistoryWithDeveloperFragments(history: ConversationProjection, contexts: Contexts, userContexts: Contexts, fragments: Fragments, watermark: bigint | null): ModelMessage[] {
  return reconstructHistoryWithDeveloperContext(history, contexts, userContexts, fragments, new Map(), watermark);
}

export function reconstructHistoryWithDeveloperContext(history: ConversationProjection, contexts: Contexts, userContexts: Contexts, fragments: Fragments, prefixes: Fragments, watermark: bigint | null): ModelMessage[] {
  if (history.hasUnknownToolOutcome())
    fail('ToolOutcomeUnknown');
  if (watermark !== null) {
    const [tail, laterContexts] = afterCheckpoint(history, contexts, watermark);
    return reconstructHistoryInternal(tail, laterContexts, userContexts, fragments, prefixes, true);
  }
  return reconstructHistoryInternal(history, contexts, userContexts, fragments, prefixes, true);
}

export function reconstructHistoryAfterCheckpoint(history: ConversationProjection, contexts: Contexts, userContexts: Contexts, watermark: bigint): ModelMessage[] {
  if (history.hasUnknownToolOutcome())
    fail('ToolOutcomeUnknown');
  const [tail, laterContexts] = afterCheckpoint(history, contexts, watermark);
  return reconstructHistoryInternal(tail, laterContexts, userContexts, new Map(), new Map(), true);
}

function afterCheckpoint(history: ConversationProjection, contexts: Contexts, watermark: bigint): readonly [ConversationProjection, Contexts] {
  let tail: ConversationProjection;
  try {
    tail = history.contextTail(watermark);
  } catch {
    return fail('InvalidOrder');
  }
  return [
    tail,
    new Map([...contexts].filter(([turn]) => history.turnStartedAfter(turn, watermark))
      .map(([id, parts]) => [id, structuredClone(parts)])),
  ];
}

function reconstructHistoryInternal(history: ConversationProjection, contexts: Contexts, userContexts: Contexts, fragments: Fragments, prefixes: Fragments, allowInterruptedToolCalls: boolean): ModelMessage[] {
  if (history.hasUnknownToolOutcome())
    fail('ToolOutcomeUnknown');
  if (history.activeTurn() !== null)
    fail('ActiveTurn');
  if ([...prefixes].some(([id, bodies]) => bodies.length === 0 || history.turn(id)?.taskKind !== 'regular')) {
    fail('InvalidOrder');
  }
  if ([...contexts.keys()].some(id => history.turn(id) === undefined)) {
    fail('InvalidOrder');
  }
  if ([...fragments].some(([anchor, bodies]) => bodies.length === 0 || bodies.some(body => rustTrim(body) === '')
    || !history.turnOrder().some(id => {
      const turn = history.turn(id), item = turn?.items.get(anchor);
      return turn?.taskKind === 'regular' && item?.completed && ['assistantMessage', 'toolResult'].includes(item.kind.type);
    }))) {
    fail('InvalidOrder');
  }
  const messages: ModelMessage[] = [];
  for (const turnId of history.turnOrder()) {
    const turn = history.turn(turnId) ?? fail('InvalidOrder');
    if (turn.taskKind !== 'regular')
      continue;
    for (const text of prefixes.get(turnId) ?? []) {
      messages.push({ kind: 'developer', text });
    }
    const context = contexts.get(turnId);
    if (context !== undefined && context.length !== 0) {
      messages.push({
        kind: 'user',
        content: structuredClone(context),
        sourceItemId: null,
      });
    }
    const interruptedTurn = allowInterruptedToolCalls && turn.outcome !== null && turn.outcome !== 'completed'
      && [...turn.items.values()].some(item => item.interrupted && ['toolCall', 'toolResult'].includes(item.kind.type));
    if (interruptedTurn) {
      messages.push({
        kind: 'assistant',
        phase: null,
        content: [{
            kind: 'text',
            text: '[History notice: the interrupted turn was omitted and will not be replayed.]',
          }],
        toolCalls: [],
      });
      for (const id of turn.itemOrder) {
        for (const text of fragments.get(id) ?? []) {
          messages.push({ kind: 'developer', text });
        }
      }
      continue;
    }
    const results = new Set([...turn.items.values()].flatMap(item => item.kind.type === 'toolResult' ? [item.kind.callId] : []));
    const pending: [string, string][] = [];
    const replayIds = new Map<string, string>();
    for (const itemId of turn.itemOrder) {
      const item = turn.items.get(itemId) ?? fail('InvalidOrder');
      const kind = item.kind;
      switch (kind.type) {
        case 'contextCompaction': break;
        case 'hookPrompt':
          if (!item.completed)
            fail('IncompleteInput');
          finishMissing(messages, pending, results);
          messages.push({
            kind: 'user',
            content: kind.fragments.map(part => ({ kind: 'text', text: part.inputText })),
            sourceItemId: itemId,
          });
          break;
        case 'userMessage':
        case 'assistantMessage': {
          if (kind.type === 'assistantMessage' && !item.completed)
            continue;
          if (kind.type === 'userMessage')
            finishMissing(messages, pending, results);
          if (!item.completed)
            fail('IncompleteInput');
          const content: ContentPart[] = item.text === '' ? [] : [{ kind: 'text', text: item.text }];
          if (kind.type === 'userMessage') {
            content.unshift(...structuredClone(userContexts.get(itemId) ?? []));
          }
          if (kind.type === 'userMessage' && content.length === 0) {
            fail('IncompleteInput');
          }
          messages.push(kind.type === 'userMessage' ? {
            kind: 'user',
            content,
            sourceItemId: itemId,
          } : canonical(itemId, item, {
            type: 'message',
            itemId: item.source?.providerItemId ?? itemId,
            text: item.text,
            phase: item.nativePhase,
          }));
          break;
        }
        case 'reasoningSummary':
          if (!item.completed)
            continue;
          messages.push(canonical(itemId, item, {
            type: 'reasoningSummary',
            itemId: item.source?.providerItemId ?? itemId,
            text: item.text,
            parts: structuredClone(kind.parts),
          }));
          break;
        case 'toolCall': {
          if (!item.completed)
            fail('IncompleteInput');
          const replayId = historyToolCallId(itemId);
          replayIds.set(kind.callId, replayId);
          messages.push(canonical(itemId, item, {
            type: 'toolCall',
            callId: replayId,
            name: kind.name,
            rawArgumentsJson: item.text,
            namespace: kind.namespace,
          }));
          pending.push([kind.callId, replayId]);
          break;
        }
        case 'providerNative':
          if (!item.completed)
            fail('IncompleteInput');
          messages.push(canonical(itemId, item, null));
          break;
        case 'toolResult': {
          const index = pending.findIndex(([id]) => id === kind.callId);
          if (index === -1)
            fail('InvalidOrder');
          pending.splice(index, 1);
          const replayId = replayIds.get(kind.callId) ?? fail('InvalidOrder');
          const content = !item.completed ? `${item.text}\n${UNKNOWN_RESULT}` : kind.isError !== null ? item.text
            : `${item.text}\n[History notice: the original tool success/error status was not recorded.]`;
          const isError = !item.completed || (kind.isError ?? true);
          messages.push({
            kind: 'toolResult',
            callId: replayId,
            content,
            isError,
          });
          break;
        }
      }
      const bodies = fragments.get(itemId);
      if (bodies !== undefined) {
        if (pending.length !== 0)
          fail('InvalidOrder');
        for (const text of bodies)
          messages.push({ kind: 'developer', text });
      }
    }
    finishMissing(messages, pending, results);
  }
  return messages;
}

function canonical(id: string, item: ItemProjection, normalized: ModelOutputItem | null): ModelMessage {
  let native: CompletedModelItem['native'] = null;
  if (item.source?.providerDataJson != null) {
    try {
      native = NativeItemData.fromJson(item.source.providerDataJson).toWire();
    } catch (error) {
      if (error instanceof NativeItemError) {
        throw new HistoryError('NativeItem', error);
      }
      throw error;
    }
  }
  const complete: CompletedModelItem = {
    canonicalItemId: id,
    normalized,
    native,
  };
  try {
    validateCompletedModelItem(complete);
  } catch {
    return fail('InvalidOrder');
  }
  return { kind: 'canonicalOutput', item: complete };
}
const UNKNOWN_RESULT = '[History notice: no complete durable tool result was recorded. Execution outcome is unknown; this is a synthetic context marker, not an execution result. Reconcile external state before retrying effects.]';

function finishMissing(messages: ModelMessage[], pending: [string, string][], recordedResults: ReadonlySet<string>): void {
  if (pending.some(([id]) => recordedResults.has(id)))
    fail('InvalidOrder');
  for (const [, callId] of pending.splice(0)) {
    messages.push({
      kind: 'toolResult',
      callId,
      content: UNKNOWN_RESULT,
      isError: true,
    });
  }
}
