// Port of protocol/event.rs at Workbench c54f796; construction and deserialization share validation.
import { decodeJsonValue, encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { childSubmissionRequestId } from '../conversation/identity.mts';
import type { ConversationId } from '../conversation/identity.mts';
import { validateCreateBound } from '../conversation/catalog/mutation.mts';
import { hasControl, isNilUuid, rustTrim, utf8Length } from '../primitives.mts';
import { NativeItemData, MAX_NATIVE_ITEM_BYTES } from './native-item.mts';
import { validateSummaryParts } from './reasoning.mts';
import { AgentEventSerde, UncheckedEventSerde, HookPromptFragmentSerde } from './event.wire.mts';
import { ReasoningSummaryPartSerde } from './reasoning.wire.mts';
import type { AgentEvent as EventWire, EventPayload, ItemKind, CanonicalItemSource, HookPromptFragment, ModelIdentity } from './event.wire.mts';

export type { EventPayload, ItemKind, CanonicalItemSource, HookPromptFragment, ModelIdentity, TurnPhase, TurnOutcome, TaskKind, AssistantMessagePhase, FailureCategory } from './event.wire.mts';
export { AgentEventSerde, ModelIdentitySerde, TurnPhaseSerde, TurnOutcomeSerde, TaskKindSerde, ItemKindSerde, EventPayloadSerde, CanonicalItemSourceSerde, HookPromptFragmentSerde, AssistantMessagePhaseSerde, FailureCategorySerde } from './event.wire.mts';
export const MAX_EVENT_NAME_CHARS = 256;
const MAX_SAFE_INTEGER = 9007199254740991n;
const MAX_USIZE = (1n << 64n) - 1n;
const fragmentsSerde = defineSerde<readonly HookPromptFragment[]>({
  kind: 'array',
  item: {
    kind: 'ref', resolve: () => HookPromptFragmentSerde.shape
  },
});
const partsSerde = defineSerde<readonly import('./reasoning.wire.mts').ReasoningSummaryPart[]>({
  kind: 'array',
  item: {
    kind: 'ref', resolve: () => ReasoningSummaryPartSerde.shape
  },
});
const MESSAGES = {
  UnsupportedSchema: 'unsupported agent event schema',
  InvalidEvent: 'invalid agent event',
} as const;

export class EventError extends Error {
  readonly code: keyof typeof MESSAGES;
  constructor(code: EventError['code']) {
    super(MESSAGES[code]);
    this.name = 'EventError';
    this.code = code;
  }
}

function validName(value: string): boolean {
  return rustTrim(value) !== '' && [...value].length <= MAX_EVENT_NAME_CHARS;
}

function optionalName(value: string | null | undefined): boolean {
  return value == null || validName(value);
}

function validModel(value: ModelIdentity): boolean {
  return validName(value.providerId) && validName(value.modelId) && optionalName(value.revision);
}

function namespaceMetadataBytes(value: string | null | undefined): bigint {
  if (value == null)
    return 0n;
  try {
    return BigInt(encodeJsonValue(value).length);
  } catch {
    return MAX_USIZE;
  }
}

function providerBytes(source: CanonicalItemSource | null): bigint {
  return source?.providerDataJson == null ? 0n : utf8Length(source.providerDataJson);
}

function validSource(source: CanonicalItemSource | null): boolean {
  if (source === null)
    return true;
  if (isNilUuid(source.attemptId) || !optionalName(source.providerItemId)) {
    return false;
  }
  if (source.providerDataJson === null)
    return true;
  if (utf8Length(source.providerDataJson) > BigInt(MAX_NATIVE_ITEM_BYTES)) {
    return false;
  }
  try {
    decodeJsonValue(new TextEncoder().encode(source.providerDataJson));
    return true;
  } catch {
    return false;
  }
}

function validAccepted(payload: Extract<EventPayload, {
  type: 'itemAccepted';
}>): boolean {
  const { kind, text, phase, source } = payload;
  if (isNilUuid(payload.itemId) || utf8Length(text) > BigInt(MAX_NATIVE_ITEM_BYTES)
    || kind.type === 'userMessage' || kind.type === 'contextCompaction'
    || phase !== null && kind.type !== 'assistantMessage' || phase === 'reasoning') {
    return false;
  }
  let valid = true;
  switch (kind.type) {
    case 'toolCall':
      valid = !isNilUuid(kind.callId) && validName(kind.name) && optionalName(kind.providerCallId)
        && namespaceMetadataBytes(kind.namespace) + providerBytes(source) <= BigInt(MAX_NATIVE_ITEM_BYTES);
      break;
    case 'toolResult':
      valid = !isNilUuid(kind.callId);
      break;
    case 'hookPrompt': {
      const runs = new Set<string>();
      valid = !isNilUuid(kind.invocationId) && kind.fragments.length > 0 && kind.fragments.length <= 32
        && text === '' && source === null && kind.fragments.every(fragment => {
        if (isNilUuid(fragment.runId) || runs.has(fragment.runId) || fragment.inputText === '') {
          return false;
        }
        runs.add(fragment.runId);
        return true;
      });
      if (valid) {
        try {
          valid = fragmentsSerde.encode(kind.fragments).length <= MAX_NATIVE_ITEM_BYTES;
        } catch {
          valid = false;
        }
      }
      break;
    }
    case 'reasoningSummary':
      valid = validateSummaryParts(text, kind.parts);
      if (valid) {
        try {
          valid = BigInt(partsSerde.encode(kind.parts).length) + providerBytes(source) <= BigInt(MAX_NATIVE_ITEM_BYTES);
        } catch {
          valid = false;
        }
      }
      break;
    case 'providerNative':
      valid = text === '' && phase === null && !['message', 'function_call'].includes(kind.itemType)
        && source?.providerDataJson != null;
      if (valid) {
        try {
          valid = NativeItemData.fromJson(source?.providerDataJson ?? '').itemType === kind.itemType;
        } catch {
          valid = false;
        }
      }
      break;
    default: break;
  }
  return valid && validSource(source);
}

function validPayload(payload: EventPayload): boolean {
  switch (payload.type) {
    case 'childCreationPrepared': {
      const versionValid = payload.version === 1 && payload.submissionRequestId == null
        || payload.version === 2 && payload.submissionRequestId === childSubmissionRequestId(payload.childId);
      if (!versionValid || isNilUuid(payload.turnId) || isNilUuid(payload.callId)) {
        return false;
      }
      try {
        validateCreateBound({
          operation_id: payload.operationId,
          id: payload.childId,
          binding: payload.binding,
        });
        return true;
      } catch {
        return false;
      }
    }
    case 'toolReceiptPending':
    case 'toolReceiptConfirmed': return !isNilUuid(payload.turnId) && !isNilUuid(payload.callId);
    case 'modelOutputInterleavingStarted': return !isNilUuid(payload.turnId) && !isNilUuid(payload.attemptId);
    case 'conversationRolledBack': return !isNilUuid(payload.turnId) && payload.userTurns > 0;
    case 'modelResponseStarted': return validName(payload.responseId) && (payload.model === null || validModel(payload.model));
    case 'turnStarted':
    case 'modelIdentityObserved':
    case 'modelRequestStarted': return validModel(payload.model);
    case 'itemStarted': {
      const kind = payload.kind;
      if (kind.type === 'providerNative' || kind.type === 'hookPrompt')
        return false;
      if (kind.type === 'reasoningSummary')
        return kind.parts.length === 0;
      if (kind.type === 'toolCall') {
        return validName(kind.name) && optionalName(kind.providerCallId)
          && namespaceMetadataBytes(kind.namespace) <= BigInt(MAX_NATIVE_ITEM_BYTES);
      }
      return true;
    }
    case 'textDelta': return payload.text !== '' && [...payload.text].length <= 65536;
    case 'reasoningSummaryPartAdded': return !isNilUuid(payload.itemId);
    case 'reasoningSummaryDelta': return !isNilUuid(payload.itemId) && payload.text !== '' && [...payload.text].length <= 65536;
    case 'itemAccepted': return validAccepted(payload);
    case 'modelOutputOrder': return payload.itemIds.length > 0 && payload.itemIds.length <= 500
      && payload.itemIds.every(id => !isNilUuid(id)) && new Set(payload.itemIds).size === payload.itemIds.length;
    case 'itemPhaseChanged': return !payload.native || payload.phase !== 'reasoning';
    case 'modelRequestFailed':
    case 'turnFailed':
      return rustTrim(payload.error) !== '' && [...payload.error].length <= 1024 && !hasControl(payload.error);
    case 'usage':
    case 'modelRequestFinished':
    case 'modelCompactionFinished':
      return (payload.inputTokens === null || payload.inputTokens <= MAX_SAFE_INTEGER)
        && (payload.outputTokens === null || payload.outputTokens <= MAX_SAFE_INTEGER);
    default: return true;
  }
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value))
      freeze(child);
    Object.freeze(value);
  }
  return value;
}

export class AgentEvent {
  readonly #wire: EventWire;
  private constructor(wire: EventWire) {
    this.#wire = freeze(structuredClone(wire));
  }
  static new(conversationId: ConversationId, seq: bigint, timestampMs: bigint, requestId: string, payload: EventPayload): AgentEvent {
    if (seq === 0n || seq > MAX_SAFE_INTEGER || timestampMs > MAX_SAFE_INTEGER || !validPayload(payload)) {
      throw new EventError('InvalidEvent');
    }
    return new AgentEvent({
      schemaVersion: 1,
      conversationId,
      seq,
      timestampMs,
      requestId,
      payload,
    });
  }
  static fromWire(wire: EventWire): AgentEvent {
    if (wire.schemaVersion !== 1)
      throw new EventError('UnsupportedSchema');
    return AgentEvent.new(wire.conversationId, wire.seq, wire.timestampMs, wire.requestId, wire.payload);
  }
  conversationId(): ConversationId {
    return this.#wire.conversationId;
  }
  seq(): bigint {
    return this.#wire.seq;
  }
  requestId(): string {
    return this.#wire.requestId;
  }
  payload(): EventPayload {
    return this.#wire.payload;
  }
  clone(): AgentEvent {
    return new AgentEvent(this.#wire);
  }
  inheritedBy(conversationId: ConversationId): AgentEvent {
    return new AgentEvent({ ...this.#wire, conversationId });
  }
  toWire(): EventWire {
    return structuredClone(this.#wire);
  }
  toJSON(): EventWire {
    return this.toWire();
  }
}

export function decodeAgentEvent(bytes: Uint8Array | string): AgentEvent {
  return AgentEvent.fromWire(UncheckedEventSerde.decode(typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes));
}

export function encodeAgentEvent(event: AgentEvent): Uint8Array {
  return AgentEventSerde.encode(event.toWire());
}

export function payloadTurnId(payload: EventPayload): string {
  return payload.turnId;
}

export function canonicalItemSourceDebug(source: CanonicalItemSource): object {
  return {
    ...source,
    providerDataJson: source.providerDataJson === null ? null : '[redacted]',
  };
}
