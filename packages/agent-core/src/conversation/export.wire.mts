/** One-time generated Serde boundary from packages/agent-core/src/conversation/export.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type { JsonValue } from "@research-assistant/workbench-backend-sdk/json-wire";
import type { SerdeResult, Serde, Shape } from "@research-assistant/workbench-backend-sdk/serde";
import { defineSerde } from "@research-assistant/workbench-backend-sdk/serde";
import { type ModelIdentity, ModelIdentitySerde } from "../protocol/event.wire.mts";
import { type TurnPhase, TurnPhaseSerde } from "../protocol/event.wire.mts";
import { type TurnOutcome, TurnOutcomeSerde } from "../protocol/event.wire.mts";
import { type HookPromptFragment, HookPromptFragmentSerde } from "../protocol/event.wire.mts";
import { type ReasoningSummaryPart, ReasoningSummaryPartSerde } from "../protocol/reasoning.wire.mts";

export interface ConversationExport {
  readonly "format": string;
  readonly "schemaVersion": number;
  readonly "conversation": ExportMetadata;
  readonly "watermark": bigint;
  readonly "turns": readonly (ExportTurn)[];
}
export const ConversationExportSerde = defineSerde<ConversationExport>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    "format": { shape: { kind: 'string' } },
    "schemaVersion": { shape: { kind: 'u8' } },
    "conversation": { shape: { kind: 'ref', resolve: () => ExportMetadataSerde.shape } },
    "watermark": { shape: { kind: 'u64' } },
    "turns": { shape: { kind: 'array', item: { kind: 'ref', resolve: () => ExportTurnSerde.shape } } },
  },
});

export interface ExportMetadata {
  readonly "id": string;
  readonly "title": string;
  readonly "archived": boolean;
  readonly "createdAt": string;
  readonly "updatedAt": string;
}
export const ExportMetadataSerde = defineSerde<ExportMetadata>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    "id": { shape: { kind: 'uuid' } },
    "title": { shape: { kind: 'string' } },
    "archived": { shape: { kind: 'bool' } },
    "createdAt": { shape: { kind: 'string' } },
    "updatedAt": { shape: { kind: 'string' } },
  },
});

export interface ExportTurn {
  readonly "id": string;
  readonly "contextSnapshotId": string;
  readonly "model": ModelIdentity;
  readonly "phase": TurnPhase;
  readonly "outcome": (TurnOutcome | null);
  readonly "inputTokens": (bigint | null);
  readonly "outputTokens": (bigint | null);
  readonly "items": readonly (ExportItem)[];
  readonly "attempts": readonly (ExportAttempt)[];
}
export const ExportTurnSerde = defineSerde<ExportTurn>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    "id": { shape: { kind: 'uuid' } },
    "contextSnapshotId": { shape: { kind: 'uuid' } },
    "model": { shape: { kind: 'ref', resolve: () => ModelIdentitySerde.shape } },
    "phase": { shape: { kind: 'ref', resolve: () => TurnPhaseSerde.shape } },
    "outcome": { shape: { kind: 'option', item: { kind: 'ref', resolve: () => TurnOutcomeSerde.shape } } },
    "inputTokens": { shape: { kind: 'option', item: { kind: 'u64' } } },
    "outputTokens": { shape: { kind: 'option', item: { kind: 'u64' } } },
    "items": { shape: { kind: 'array', item: { kind: 'ref', resolve: () => ExportItemSerde.shape } } },
    "attempts": { shape: { kind: 'array', item: { kind: 'ref', resolve: () => ExportAttemptSerde.shape } } },
  },
});

export interface ExportAttempt {
  readonly "id": string;
  readonly "requestedModel": ModelIdentity;
  readonly "actualModel": (ModelIdentity | null);
  readonly "outcome": (TurnOutcome | null);
  readonly "inputTokens": (bigint | null);
  readonly "outputTokens": (bigint | null);
}
export const ExportAttemptSerde = defineSerde<ExportAttempt>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    "id": { shape: { kind: 'uuid' } },
    "requestedModel": { shape: { kind: 'ref', resolve: () => ModelIdentitySerde.shape } },
    "actualModel": { shape: { kind: 'option', item: { kind: 'ref', resolve: () => ModelIdentitySerde.shape } } },
    "outcome": { shape: { kind: 'option', item: { kind: 'ref', resolve: () => TurnOutcomeSerde.shape } } },
    "inputTokens": { shape: { kind: 'option', item: { kind: 'u64' } } },
    "outputTokens": { shape: { kind: 'option', item: { kind: 'u64' } } },
  },
});

export interface ExportItem {
  readonly "id": string;
  readonly "kind": ExportItemKind;
  readonly "text": string;
  readonly "completed": boolean;
  readonly "interrupted": boolean;
}
export const ExportItemSerde = defineSerde<ExportItem>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    "id": { shape: { kind: 'uuid' } },
    "kind": { shape: { kind: 'ref', resolve: () => ExportItemKindSerde.shape } },
    "text": { shape: { kind: 'string' } },
    "completed": { shape: { kind: 'bool' } },
    "interrupted": { shape: { kind: 'bool' } },
  },
});
export type ExportItemKind = {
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
  readonly "namespace": (string | null);
} | {
  readonly "type": "toolResult";
  readonly "callId": string;
  readonly "isError": (boolean | null);
};
export const ExportItemKindSerde = defineSerde<ExportItemKind>({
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
        denyUnknown: false,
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
        denyUnknown: false,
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
        denyUnknown: false,
        fields: {
          "itemType": { shape: { kind: 'string' } }
        },
      },
    },
    {
      name: "toolCall",
      shape: {
        kind: 'struct',
        denyUnknown: false,
        fields: {
          "callId": { shape: { kind: 'uuid' } },
          "name": { shape: { kind: 'string' } },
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
        denyUnknown: false,
        fields: {
          "callId": { shape: { kind: 'uuid' } },
          "isError": { shape: { kind: 'option', item: { kind: 'bool' } } },
        },
      },
    },
  ],
});
