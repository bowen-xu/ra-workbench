/** One-time generated Serde boundary from packages/agent-core/src/model/types.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type { JsonValue } from "@research-assistant/workbench-backend-sdk/json-wire";
import type { SerdeResult, Serde, Shape } from "@research-assistant/workbench-backend-sdk/serde";
import { defineSerde, readShape, writeShape } from "@research-assistant/workbench-backend-sdk/serde";
import { intentFromStored } from './tool-intent.mts';
import { type AssistantMessagePhase, AssistantMessagePhaseSerde } from "../protocol/event.wire.mts";
import { type ReasoningSummary, ReasoningSummarySerde } from "./reasoning.wire.mts";
import { type NativeItemData, NativeItemDataSerde } from "../protocol/native-item.wire.mts";

export interface ToolCall {
  readonly "callId": string;
  readonly "name": string;
  readonly "namespace": (string | null);
  readonly "arguments": JsonValue;
  readonly "rawArgumentsJson": (string | null);
}
export const ToolCallSerde = defineSerde<ToolCall>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    "callId": { shape: { kind: 'string' } },
    "name": { shape: { kind: 'string' } },
    "namespace": {
      shape: { kind: 'option', item: { kind: 'string' } },
      skipNone: true,
      default: null,
    },
    "arguments": { shape: { kind: 'json' } },
    "rawArgumentsJson": {
      shape: { kind: 'option', item: { kind: 'string' } },
      skipNone: true,
      default: null,
    },
  },
});

export interface ToolCallIntent {
  readonly "callId": string;
  readonly "name": string;
  readonly "rawArgumentsJson": string;
  readonly "namespace": (string | null);
}
const toolCallIntentOutput: Shape = {
  kind: 'struct',
  denyUnknown: false,
  fields: {
    "callId": { shape: { kind: 'string' } },
    "name": { shape: { kind: 'string' } },
    "rawArgumentsJson": { shape: { kind: 'string' } },
    "namespace": {
      shape: { kind: 'option', item: { kind: 'string' } },
      skipNone: true,
      default: null,
    },
  },
};

interface StoredIntentInput {
  readonly callId: string;
  readonly name: string;
  readonly namespace: string | null;
  readonly arguments: {
    readonly some: JsonValue;
  } | null;
  readonly rawArgumentsJson: string | null;
}
// The original present_value decoder distinguishes an absent parsed argument
// from an explicit JSON null. Earlier checkpoints may contain both copies.
const storedIntent = defineSerde<StoredIntentInput>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    callId: { shape: { kind: 'string' } },
    name: { shape: { kind: 'string' } },
    namespace: { shape: { kind: 'option', item: { kind: 'string' } }, default: null },
    arguments: {
      shape: {
        kind: 'custom',
        read: value => ({ some: readShape({ kind: 'json' }, value) as JsonValue }),
        write: () => {
          throw new Error('STORED_INTENT_INPUT_ONLY');
        },
      },
      default: null,
    },
    rawArgumentsJson: { shape: { kind: 'option', item: { kind: 'string' } }, default: null },
  },
});
export const ToolCallIntentSerde = defineSerde<ToolCallIntent>({
  kind: 'custom',
  read(value) {
    const parsed = readShape(storedIntent.shape, value) as StoredIntentInput;
    return intentFromStored({
      callId: parsed.callId,
      name: parsed.name,
      namespace: parsed.namespace,
      rawArgumentsJson: parsed.rawArgumentsJson,
      ...(parsed.arguments === null ? {} : { arguments: parsed.arguments.some }),
    });
  },
  write: value => writeShape(toolCallIntentOutput, value),
});

export interface CapturedHistoryRef {
  readonly "conversationId": string;
  readonly "throughSeq": bigint;
  readonly "afterSeq": bigint;
  readonly "turns": readonly (CapturedTurnRef)[];
}
export const CapturedHistoryRefSerde = defineSerde<CapturedHistoryRef>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    "conversationId": { shape: { kind: 'uuid' } },
    "throughSeq": { shape: { kind: 'u64' } },
    "afterSeq": { shape: { kind: 'u64' } },
    "turns": { shape: { kind: 'array', item: { kind: 'ref', resolve: () => CapturedTurnRefSerde.shape } } },
  },
});

export interface CapturedTurnRef {
  readonly "turnId": string;
  readonly "userItemIds": readonly (string)[];
}
export const CapturedTurnRefSerde = defineSerde<CapturedTurnRef>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    "turnId": { shape: { kind: 'uuid' } },
    "userItemIds": { shape: { kind: 'array', item: { kind: 'uuid' } } },
  },
});

export interface AssistantMessage {
  readonly "itemId": string;
  readonly "text": string;
  readonly "phase": (AssistantMessagePhase | null);
}
export const AssistantMessageSerde = defineSerde<AssistantMessage>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    "itemId": { shape: { kind: 'string' } },
    "text": { shape: { kind: 'string' } },
    "phase": { shape: {
        kind: 'option',
        item: { kind: 'ref', resolve: () => AssistantMessagePhaseSerde.shape },
      } },
  },
});
export type ModelOutputItem = (AssistantMessage & {
  readonly "type": "message";
}) | (ReasoningSummary & {
  readonly "type": "reasoningSummary";
}) | (ToolCallIntent & {
  readonly "type": "toolCall";
});
export const ModelOutputItemSerde = defineSerde<ModelOutputItem>({
  kind: 'enum',
  tag: "type",
  variants: [
    { name: "message", shape: { kind: 'ref', resolve: () => AssistantMessageSerde.shape } },
    {
      name: "reasoningSummary",
      shape: { kind: 'ref', resolve: () => ReasoningSummarySerde.shape },
    },
    { name: "toolCall", shape: { kind: 'ref', resolve: () => ToolCallIntentSerde.shape } },
  ],
});

export interface CompletedModelItem {
  readonly "canonicalItemId": (string | null);
  readonly "normalized": (ModelOutputItem | null);
  readonly "native": (NativeItemData | null);
}
export const CompletedModelItemSerde = defineSerde<CompletedModelItem>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    "canonicalItemId": {
      shape: { kind: 'option', item: { kind: 'uuid' } },
      skipNone: true,
      default: null,
    },
    "normalized": {
      shape: { kind: 'option', item: { kind: 'ref', resolve: () => ModelOutputItemSerde.shape } },
      skipNone: true,
      default: null,
    },
    "native": {
      shape: { kind: 'option', item: { kind: 'ref', resolve: () => NativeItemDataSerde.shape } },
      skipNone: true,
      default: null,
    },
  },
});
