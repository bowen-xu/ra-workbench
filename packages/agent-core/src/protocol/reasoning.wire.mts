/** One-time generated Serde boundary from packages/agent-core/src/protocol/reasoning.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type { JsonValue } from "@research-assistant/workbench-backend-sdk/json-wire";
import type { SerdeResult, Serde, Shape } from "@research-assistant/workbench-backend-sdk/serde";
import { defineSerde } from "@research-assistant/workbench-backend-sdk/serde";
import { parseReasoningSummaryIndex } from './reasoning.mts';

export type ReasoningSummaryIndex = string;
export const ReasoningSummaryIndexSerde = defineSerde<ReasoningSummaryIndex>({
  kind: 'validated',
  shape: { kind: 'string' },
  validate(value) {
    if (typeof value !== 'string') {
      throw new Error('invalid reasoning summary index');
    }
    parseReasoningSummaryIndex(value);
  },
});

export interface ReasoningSummaryPart {
  readonly "index": ReasoningSummaryIndex;
  readonly "startByte": bigint;
  readonly "lenByte": bigint;
}
export const ReasoningSummaryPartSerde = defineSerde<ReasoningSummaryPart>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    "index": { shape: { kind: 'ref', resolve: () => ReasoningSummaryIndexSerde.shape } },
    "startByte": { shape: { kind: 'usize' } },
    "lenByte": { shape: { kind: 'usize' } },
  },
});
