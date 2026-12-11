/** One-time generated Serde boundary from packages/agent-core/src/context/checkpoint.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type { JsonValue } from "@research-assistant/workbench-backend-sdk/json-wire";
import type { SerdeResult, Serde, Shape } from "@research-assistant/workbench-backend-sdk/serde";
import { defineSerde } from "@research-assistant/workbench-backend-sdk/serde";
import { type AssistantMessagePhase, AssistantMessagePhaseSerde } from "../protocol/event.wire.mts";
import { type CompletedModelItem, CompletedModelItemSerde } from "../model/types.wire.mts";
import { type CompactionBinding, CompactionBindingSerde } from "./compaction-strategy.wire.mts";
import { type CompactionPhase, CompactionPhaseSerde } from "./compaction-strategy.wire.mts";
import { type CompactionOutput, CompactionOutputSerde } from "./compaction-strategy.wire.mts";

export type StoredContent = {
  readonly "type": "text";
  readonly "text": string;
} | {
  readonly "type": "image";
  readonly "media_type": string;
  readonly "sha256": string;
  readonly "byte_length": bigint;
};
export const StoredContentSerde = defineSerde<StoredContent>({
  kind: 'enum',
  tag: "type",
  variants: [
    {
      name: "text",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "text": { shape: { kind: 'string' } }
        },
      },
    },
    {
      name: "image",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "media_type": { shape: { kind: 'string' } },
          "sha256": { shape: { kind: 'string' } },
          "byte_length": { shape: { kind: 'u64' } },
        },
      },
    },
  ],
});
export type StoredMessage = {
  readonly "role": "developer";
  readonly "text": string;
} | {
  readonly "role": "user";
  readonly "content": readonly (StoredContent)[];
  readonly "source_item_id": (string | null);
} | {
  readonly "role": "assistant";
  readonly "content": readonly (StoredContent)[];
  readonly "tool_calls": readonly (StoredCall)[];
  readonly "phase": (AssistantMessagePhase | null);
} | {
  readonly "role": "canonical_output";
  readonly "item": CompletedModelItem;
} | {
  readonly "role": "tool_result";
  readonly "call_id": string;
  readonly "content": string;
  readonly "is_error": boolean;
};
export const StoredMessageSerde = defineSerde<StoredMessage>({
  kind: 'enum',
  tag: "role",
  variants: [
    {
      name: "developer",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "text": { shape: { kind: 'string' } }
        },
      },
    },
    {
      name: "user",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "content": { shape: { kind: 'array', item: { kind: 'ref', resolve: () => StoredContentSerde.shape } } },
          "source_item_id": {
            shape: { kind: 'option', item: { kind: 'uuid' } },
            skipNone: true,
            default: null,
          },
        },
      },
    },
    {
      name: "assistant",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "content": { shape: { kind: 'array', item: { kind: 'ref', resolve: () => StoredContentSerde.shape } } },
          "tool_calls": { shape: { kind: 'array', item: { kind: 'ref', resolve: () => StoredCallSerde.shape } } },
          "phase": {
            shape: {
              kind: 'option',
              item: { kind: 'ref', resolve: () => AssistantMessagePhaseSerde.shape },
            },
            skipNone: true,
            default: null,
          },
        },
      },
    },
    {
      name: "canonical_output",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "item": { shape: { kind: 'ref', resolve: () => CompletedModelItemSerde.shape } }
        },
      },
    },
    {
      name: "tool_result",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "call_id": { shape: { kind: 'string' } },
          "content": { shape: { kind: 'string' } },
          "is_error": { shape: { kind: 'bool' } },
        },
      },
    },
  ],
});

export interface StoredCall {
  readonly "call_id": string;
  readonly "name": string;
  readonly "namespace": (string | null);
  readonly "arguments": JsonValue;
  readonly "raw_arguments_json": (string | null);
}
export const StoredCallSerde = defineSerde<StoredCall>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    "call_id": { shape: { kind: 'string' } },
    "name": { shape: { kind: 'string' } },
    "namespace": {
      shape: { kind: 'option', item: { kind: 'string' } },
      skipNone: true,
      default: null,
    },
    "arguments": { shape: { kind: 'json' } },
    "raw_arguments_json": {
      shape: { kind: 'option', item: { kind: 'string' } },
      skipNone: true,
      default: null,
    },
  },
});

export interface ContextCheckpoint {
  readonly "schema_version": number;
  readonly "window_id": string;
  readonly "conversation_id": string;
  readonly "turn_id": string;
  readonly "source_watermark": bigint;
  readonly "previous_window_id": (string | null);
  readonly "binding": CompactionBinding;
  readonly "credential_scope_id": (string | null);
  readonly "phase": CompactionPhase;
  readonly "output": CompactionOutput;
  readonly "retained": readonly (StoredMessage)[];
  readonly "canonical_context": (CanonicalContext | null);
}
export const ContextCheckpointSerde = defineSerde<ContextCheckpoint>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    "schema_version": { shape: { kind: 'u32' } },
    "window_id": { shape: { kind: 'uuid' } },
    "conversation_id": { shape: { kind: 'uuid' } },
    "turn_id": { shape: { kind: 'uuid' } },
    "source_watermark": { shape: { kind: 'u64' } },
    "previous_window_id": { shape: { kind: 'option', item: { kind: 'uuid' } } },
    "binding": { shape: { kind: 'ref', resolve: () => CompactionBindingSerde.shape } },
    "credential_scope_id": { shape: { kind: 'option', item: { kind: 'uuid' } } },
    "phase": { shape: { kind: 'ref', resolve: () => CompactionPhaseSerde.shape } },
    "output": { shape: { kind: 'ref', resolve: () => CompactionOutputSerde.shape } },
    "retained": { shape: { kind: 'array', item: { kind: 'ref', resolve: () => StoredMessageSerde.shape } } },
    "canonical_context": {
      shape: {
        kind: 'option',
        item: { kind: 'ref', resolve: () => CanonicalContextSerde.shape },
      },
      skipNone: true,
      default: null,
    },
  },
});

export interface CanonicalContext {
  readonly "before_retained": bigint;
  readonly "messages": readonly (StoredMessage)[];
}
export const CanonicalContextSerde = defineSerde<CanonicalContext>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    "before_retained": { shape: { kind: 'usize' } },
    "messages": { shape: { kind: 'array', item: { kind: 'ref', resolve: () => StoredMessageSerde.shape } } },
  },
});
