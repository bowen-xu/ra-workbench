/** One-time generated Serde boundary from packages/agent-core/src/protocol/event.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type { JsonValue } from "@research-assistant/workbench-backend-sdk/json-wire";
import type { SerdeResult, Serde, Shape } from "@research-assistant/workbench-backend-sdk/serde";
import { defineSerde } from "@research-assistant/workbench-backend-sdk/serde";
import { type ReasoningSummaryPart, ReasoningSummaryPartSerde } from "./reasoning.wire.mts";
import { type ReasoningSummaryIndex, ReasoningSummaryIndexSerde } from "./reasoning.wire.mts";
import { type ConversationBinding, ConversationBindingSerde } from "../conversation/catalog.wire.mts";
import { type ConversationId, ConversationIdSerde } from "../conversation/identity.wire.mts";

export const MAX_EVENT_NAME_CHARS = 256;

export interface ModelIdentity {
  readonly "providerId": string;
  readonly "modelId": string;
  readonly "revision": (string | null);
}
export const ModelIdentitySerde = defineSerde<ModelIdentity>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    "providerId": { shape: { kind: 'string' } },
    "modelId": { shape: { kind: 'string' } },
    "revision": { shape: { kind: 'option', item: { kind: 'string' } } },
  },
});
export type TurnPhase = "preparing" | "runningModel" | "runningTools" | "awaitingInput" | "awaitingApproval";
export const TurnPhaseSerde = defineSerde<TurnPhase>({
  kind: 'enum',
  variants: [
    {
      name: "preparing",
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: "runningModel",
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: "runningTools",
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: "awaitingInput",
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: "awaitingApproval",
      shape: { kind: 'unit' },
      unit: true,
    },
  ],
});
export type TurnOutcome = "completed" | "failed" | "canceled" | "interrupted";
export const TurnOutcomeSerde = defineSerde<TurnOutcome>({
  kind: 'enum',
  variants: [
    {
      name: "completed",
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: "failed",
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: "canceled",
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: "interrupted",
      shape: { kind: 'unit' },
      unit: true,
    },
  ],
});
export type TaskKind = "regular" | "compact";
export const TaskKindSerde = defineSerde<TaskKind>({
  kind: 'enum',
  variants: [
    {
      name: "regular",
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: "compact",
      shape: { kind: 'unit' },
      unit: true,
    }
  ],
});
export type AssistantMessagePhase = "commentary" | "reasoning" | "finalAnswer";
export const AssistantMessagePhaseSerde = defineSerde<AssistantMessagePhase>({
  kind: 'enum',
  variants: [
    {
      name: "commentary",
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: "reasoning",
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: "finalAnswer",
      shape: { kind: 'unit' },
      unit: true,
    },
  ],
});
export type FailureCategory = "admission" | "toolRound" | "persistence" | "recovery" | "provider" | "providerTemporaryUnavailable";
export const FailureCategorySerde = defineSerde<FailureCategory>({
  kind: 'enum',
  variants: [
    {
      name: "admission",
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: "toolRound",
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: "persistence",
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: "recovery",
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: "provider",
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: "providerTemporaryUnavailable",
      shape: { kind: 'unit' },
      unit: true,
    },
  ],
});
export type ItemKind = {
  readonly "type": "contextCompaction";
} | {
  readonly "type": "userMessage";
} | {
  readonly "type": "hookPrompt";
  readonly "invocationId": string;
  readonly "fragments": readonly (HookPromptFragment)[];
} | {
  readonly "type": "assistantMessage";
} | {
  readonly "type": "reasoningSummary";
  readonly "parts": readonly (ReasoningSummaryPart)[];
} | {
  readonly "type": "providerNative";
  readonly "itemType": string;
} | {
  readonly "type": "toolCall";
  readonly "callId": string;
  readonly "name": string;
  readonly "providerCallId": (string | null);
  readonly "namespace": (string | null);
} | {
  readonly "type": "toolResult";
  readonly "callId": string;
  readonly "isError": (boolean | null);
};
export const ItemKindSerde = defineSerde<ItemKind>({
  kind: 'enum',
  tag: "type",
  variants: [
    {
      name: "contextCompaction",
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: "userMessage",
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: "hookPrompt",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "invocationId": { shape: { kind: 'uuid' } },
          "fragments": { shape: {
              kind: 'array',
              item: { kind: 'ref', resolve: () => HookPromptFragmentSerde.shape },
            } },
        },
      },
    },
    {
      name: "assistantMessage",
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: "reasoningSummary",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "parts": { shape: {
              kind: 'array',
              item: { kind: 'ref', resolve: () => ReasoningSummaryPartSerde.shape },
            } }
        },
      },
    },
    {
      name: "providerNative",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "itemType": { shape: { kind: 'string' } }
        },
      },
    },
    {
      name: "toolCall",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "callId": { shape: { kind: 'uuid' } },
          "name": { shape: { kind: 'string' } },
          "providerCallId": {
            shape: { kind: 'option', item: { kind: 'string' } },
            skipNone: true,
            default: null,
          },
          "namespace": {
            shape: { kind: 'option', item: { kind: 'string' } },
            skipNone: true,
            default: null,
          },
        },
      },
    },
    {
      name: "toolResult",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "callId": { shape: { kind: 'uuid' } },
          "isError": {
            shape: { kind: 'option', item: { kind: 'bool' } },
            skipNone: true,
            default: null,
          },
        },
      },
    },
  ],
});

export interface HookPromptFragment {
  readonly "runId": string;
  readonly "inputText": string;
}
export const HookPromptFragmentSerde = defineSerde<HookPromptFragment>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    "runId": { shape: { kind: 'uuid' } },
    "inputText": { shape: { kind: 'string' } }
  },
});

export interface CanonicalItemSource {
  readonly "attemptId": string;
  readonly "ordinal": number;
  readonly "providerItemId": (string | null);
  readonly "providerDataJson": (string | null);
}
export const CanonicalItemSourceSerde = defineSerde<CanonicalItemSource>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    "attemptId": { shape: { kind: 'uuid' } },
    "ordinal": { shape: { kind: 'u32' } },
    "providerItemId": { shape: { kind: 'option', item: { kind: 'string' } } },
    "providerDataJson": { shape: { kind: 'option', item: { kind: 'string' } } },
  },
});
export type EventPayload = {
  readonly "type": "conversationRolledBack";
  readonly "turnId": string;
  readonly "userTurns": number;
} | {
  readonly "type": "modelRequestStarted";
  readonly "turnId": string;
  readonly "attemptId": string;
  readonly "model": ModelIdentity;
} | {
  readonly "type": "modelOutputInterleavingStarted";
  readonly "turnId": string;
  readonly "attemptId": string;
} | {
  readonly "type": "modelResponseStarted";
  readonly "turnId": string;
  readonly "attemptId": string;
  readonly "responseId": string;
  readonly "model": (ModelIdentity | null);
} | {
  readonly "type": "modelIdentityObserved";
  readonly "turnId": string;
  readonly "attemptId": string;
  readonly "model": ModelIdentity;
} | {
  readonly "type": "modelRequestFinished";
  readonly "turnId": string;
  readonly "attemptId": string;
  readonly "inputTokens": (bigint | null);
  readonly "outputTokens": (bigint | null);
} | {
  readonly "type": "modelCompactionFinished";
  readonly "turnId": string;
  readonly "attemptId": string;
  readonly "inputTokens": (bigint | null);
  readonly "outputTokens": (bigint | null);
} | {
  readonly "type": "modelRequestFailed";
  readonly "turnId": string;
  readonly "attemptId": string;
  readonly "error": string;
  readonly "retryable": boolean;
  readonly "category": (FailureCategory | null);
} | {
  readonly "type": "turnStarted";
  readonly "turnId": string;
  readonly "contextSnapshotId": string;
  readonly "model": ModelIdentity;
  readonly "taskKind": TaskKind;
} | {
  readonly "type": "phaseChanged";
  readonly "turnId": string;
  readonly "phase": TurnPhase;
} | {
  readonly "type": "itemStarted";
  readonly "turnId": string;
  readonly "itemId": string;
  readonly "kind": ItemKind;
} | {
  readonly "type": "itemAccepted";
  readonly "turnId": string;
  readonly "itemId": string;
  readonly "kind": ItemKind;
  readonly "text": string;
  readonly "phase": (AssistantMessagePhase | null);
  readonly "source": (CanonicalItemSource | null);
} | {
  readonly "type": "itemPhaseChanged";
  readonly "turnId": string;
  readonly "itemId": string;
  readonly "phase": AssistantMessagePhase;
  readonly "native": boolean;
} | {
  readonly "type": "modelOutputOrder";
  readonly "turnId": string;
  readonly "itemIds": readonly (string)[];
} | {
  readonly "type": "textDelta";
  readonly "turnId": string;
  readonly "itemId": string;
  readonly "text": string;
} | {
  readonly "type": "reasoningSummaryPartAdded";
  readonly "turnId": string;
  readonly "itemId": string;
  readonly "summaryIndex": ReasoningSummaryIndex;
} | {
  readonly "type": "reasoningSummaryDelta";
  readonly "turnId": string;
  readonly "itemId": string;
  readonly "summaryIndex": ReasoningSummaryIndex;
  readonly "text": string;
} | {
  readonly "type": "itemCompleted";
  readonly "turnId": string;
  readonly "itemId": string;
} | {
  readonly "type": "childCreationPrepared";
  readonly "turnId": string;
  readonly "callId": string;
  readonly "version": number;
  readonly "childId": string;
  readonly "operationId": string;
  readonly "binding": ConversationBinding;
  readonly "submissionRequestId": (string | null);
} | {
  readonly "type": "toolReceiptPending";
  readonly "turnId": string;
  readonly "callId": string;
} | {
  readonly "type": "toolReceiptConfirmed";
  readonly "turnId": string;
  readonly "callId": string;
} | {
  readonly "type": "usage";
  readonly "turnId": string;
  readonly "inputTokens": (bigint | null);
  readonly "outputTokens": (bigint | null);
} | {
  readonly "type": "turnFailed";
  readonly "turnId": string;
  readonly "error": string;
  readonly "category": FailureCategory;
} | {
  readonly "type": "turnFinished";
  readonly "turnId": string;
  readonly "outcome": TurnOutcome;
};
export const EventPayloadSerde = defineSerde<EventPayload>({
  kind: 'enum',
  tag: "type",
  variants: [
    {
      name: "conversationRolledBack",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "userTurns": { shape: { kind: 'u32' } }
        },
      },
    },
    {
      name: "modelRequestStarted",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "attemptId": { shape: { kind: 'uuid' } },
          "model": { shape: { kind: 'ref', resolve: () => ModelIdentitySerde.shape } },
        },
      },
    },
    {
      name: "modelOutputInterleavingStarted",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "attemptId": { shape: { kind: 'uuid' } }
        },
      },
    },
    {
      name: "modelResponseStarted",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "attemptId": { shape: { kind: 'uuid' } },
          "responseId": { shape: { kind: 'string' } },
          "model": { shape: { kind: 'option', item: { kind: 'ref', resolve: () => ModelIdentitySerde.shape } } },
        },
      },
    },
    {
      name: "modelIdentityObserved",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "attemptId": { shape: { kind: 'uuid' } },
          "model": { shape: { kind: 'ref', resolve: () => ModelIdentitySerde.shape } },
        },
      },
    },
    {
      name: "modelRequestFinished",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "attemptId": { shape: { kind: 'uuid' } },
          "inputTokens": { shape: { kind: 'option', item: { kind: 'u64' } } },
          "outputTokens": { shape: { kind: 'option', item: { kind: 'u64' } } },
        },
      },
    },
    {
      name: "modelCompactionFinished",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "attemptId": { shape: { kind: 'uuid' } },
          "inputTokens": { shape: { kind: 'option', item: { kind: 'u64' } } },
          "outputTokens": { shape: { kind: 'option', item: { kind: 'u64' } } },
        },
      },
    },
    {
      name: "modelRequestFailed",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "attemptId": { shape: { kind: 'uuid' } },
          "error": { shape: { kind: 'string' } },
          "retryable": { shape: { kind: 'bool' } },
          "category": {
            shape: { kind: 'option', item: { kind: 'ref', resolve: () => FailureCategorySerde.shape } },
            skipNone: true,
            default: null,
          },
        },
      },
    },
    {
      name: "turnStarted",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "contextSnapshotId": { shape: { kind: 'uuid' } },
          "model": { shape: { kind: 'ref', resolve: () => ModelIdentitySerde.shape } },
          "taskKind": {
            shape: { kind: 'ref', resolve: () => TaskKindSerde.shape },
            skipIf: value => value === 'regular',
            default: "regular",
          },
        },
      },
    },
    {
      name: "phaseChanged",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "phase": { shape: { kind: 'ref', resolve: () => TurnPhaseSerde.shape } },
        },
      },
    },
    {
      name: "itemStarted",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "itemId": { shape: { kind: 'uuid' } },
          "kind": { shape: { kind: 'ref', resolve: () => ItemKindSerde.shape } },
        },
      },
    },
    {
      name: "itemAccepted",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "itemId": { shape: { kind: 'uuid' } },
          "kind": { shape: { kind: 'ref', resolve: () => ItemKindSerde.shape } },
          "text": { shape: { kind: 'string' } },
          "phase": { shape: {
              kind: 'option',
              item: { kind: 'ref', resolve: () => AssistantMessagePhaseSerde.shape },
            } },
          "source": { shape: {
              kind: 'option',
              item: { kind: 'ref', resolve: () => CanonicalItemSourceSerde.shape },
            } },
        },
      },
    },
    {
      name: "itemPhaseChanged",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "itemId": { shape: { kind: 'uuid' } },
          "phase": { shape: { kind: 'ref', resolve: () => AssistantMessagePhaseSerde.shape } },
          "native": {
            shape: { kind: 'bool' },
            skipIf: value => value === false,
            default: false,
          },
        },
      },
    },
    {
      name: "modelOutputOrder",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "itemIds": { shape: { kind: 'array', item: { kind: 'uuid' } } },
        },
      },
    },
    {
      name: "textDelta",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "itemId": { shape: { kind: 'uuid' } },
          "text": { shape: { kind: 'string' } },
        },
      },
    },
    {
      name: "reasoningSummaryPartAdded",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "itemId": { shape: { kind: 'uuid' } },
          "summaryIndex": { shape: { kind: 'ref', resolve: () => ReasoningSummaryIndexSerde.shape } },
        },
      },
    },
    {
      name: "reasoningSummaryDelta",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "itemId": { shape: { kind: 'uuid' } },
          "summaryIndex": { shape: { kind: 'ref', resolve: () => ReasoningSummaryIndexSerde.shape } },
          "text": { shape: { kind: 'string' } },
        },
      },
    },
    {
      name: "itemCompleted",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "itemId": { shape: { kind: 'uuid' } }
        },
      },
    },
    {
      name: "childCreationPrepared",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "callId": { shape: { kind: 'uuid' } },
          "version": { shape: { kind: 'u8' } },
          "childId": { shape: { kind: 'uuid' } },
          "operationId": { shape: { kind: 'uuid' } },
          "binding": { shape: { kind: 'ref', resolve: () => ConversationBindingSerde.shape } },
          "submissionRequestId": {
            shape: { kind: 'option', item: { kind: 'uuid' } },
            skipNone: true,
            default: null,
          },
        },
      },
    },
    {
      name: "toolReceiptPending",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "callId": { shape: { kind: 'uuid' } }
        },
      },
    },
    {
      name: "toolReceiptConfirmed",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "callId": { shape: { kind: 'uuid' } }
        },
      },
    },
    {
      name: "usage",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "inputTokens": { shape: { kind: 'option', item: { kind: 'u64' } } },
          "outputTokens": { shape: { kind: 'option', item: { kind: 'u64' } } },
        },
      },
    },
    {
      name: "turnFailed",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "error": { shape: { kind: 'string' } },
          "category": { shape: { kind: 'ref', resolve: () => FailureCategorySerde.shape } },
        },
      },
    },
    {
      name: "turnFinished",
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          "turnId": { shape: { kind: 'uuid' } },
          "outcome": { shape: { kind: 'ref', resolve: () => TurnOutcomeSerde.shape } },
        },
      },
    },
  ],
});

export interface AgentEvent {
  readonly "schemaVersion": number;
  readonly "conversationId": ConversationId;
  readonly "seq": bigint;
  readonly "timestampMs": bigint;
  readonly "requestId": string;
  readonly "payload": EventPayload;
}
export const AgentEventSerde = defineSerde<AgentEvent>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    "schemaVersion": {
      shape: {
        kind: 'validated',
        shape: { kind: 'u32' },
        validate: value => {
          if (typeof value !== 'number' || value > 65535)
            throw new Error('invalid u16');
        },
      },
    },
    "conversationId": { shape: { kind: 'ref', resolve: () => ConversationIdSerde.shape } },
    "seq": { shape: { kind: 'u64' } },
    "timestampMs": { shape: { kind: 'u64' } },
    "requestId": { shape: { kind: 'uuid' } },
    "payload": { shape: { kind: 'ref', resolve: () => EventPayloadSerde.shape } },
  },
});

export interface UncheckedEvent {
  readonly "schemaVersion": number;
  readonly "conversationId": ConversationId;
  readonly "seq": bigint;
  readonly "timestampMs": bigint;
  readonly "requestId": string;
  readonly "payload": EventPayload;
}
export const UncheckedEventSerde = defineSerde<UncheckedEvent>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    "schemaVersion": {
      shape: {
        kind: 'validated',
        shape: { kind: 'u32' },
        validate: value => {
          if (typeof value !== 'number' || value > 65535)
            throw new Error('invalid u16');
        },
      },
    },
    "conversationId": { shape: { kind: 'ref', resolve: () => ConversationIdSerde.shape } },
    "seq": { shape: { kind: 'u64' } },
    "timestampMs": { shape: { kind: 'u64' } },
    "requestId": { shape: { kind: 'uuid' } },
    "payload": { shape: { kind: 'ref', resolve: () => EventPayloadSerde.shape } },
  },
});
