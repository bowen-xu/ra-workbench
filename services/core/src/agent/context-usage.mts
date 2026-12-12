// Original context_usage.rs. Sampling-window usage remains distinct from cumulative billing and compact I/O.
import { isDeepStrictEqual as equal } from 'node:util';
import { isNilUuid, rustTrim } from '@research-assistant/agent-core/primitives';
import { ModelIdentitySerde, type ModelIdentity } from '@research-assistant/agent-core/protocol';
import { AutoCompactionScopeSerde, type AutoCompactionScope } from '@research-assistant/agent-core/context/accounting';
import { CompactionBudgetSerde, compactionLimitsForScope, type CompactionBudget } from '@research-assistant/agent-core/context/compaction-strategy';
import { defineSerde, type Serde, type Shape } from '@research-assistant/workbench-backend-sdk/serde';

const MAX_SAFE = 9007199254740991n;

interface Sample {
  turnId: string;
  requestId: string;
  windowId: string | null;
  model: ModelIdentity;
  actualModel: ModelIdentity;
  actualModelObserved: boolean;
  inputTokens: bigint | null;
  outputTokens: bigint | null;
  estimatedTokens: bigint | null;
  budget: CompactionBudget | null;
  scope: AutoCompactionScope;
}

export interface WindowUsageSample extends Sample {
}

export class WindowUsageSample {
  constructor(values: Sample) {
    Object.assign(this, values);
  }
  validate(): boolean {
    if (isNilUuid(this.turnId) || isNilUuid(this.requestId) || this.windowId !== null && isNilUuid(this.windowId) || [this.model, this.actualModel].some(model => rustTrim(model.providerId) === '' || rustTrim(model.modelId) === '') || this.actualModel.providerId !== this.model.providerId || [this.inputTokens, this.outputTokens, this.estimatedTokens].some(value => value !== null && value > MAX_SAFE)) {
      return false;
    }
    if (this.inputTokens !== null && this.outputTokens !== null && this.inputTokens + this.outputTokens > MAX_SAFE) {
      return false;
    }
    if (this.budget !== null) {
      if (this.budget.context_window_tokens > MAX_SAFE || this.budget.output_reserve_tokens > MAX_SAFE || this.budget.configured_trigger_tokens !== null && this.budget.configured_trigger_tokens > MAX_SAFE) {
        return false;
      }
      try {
        compactionLimitsForScope(this.budget, this.scope);
      } catch {
        return false;
      }
    }
    return true;
  }
  observedTokens(): bigint | null {
    if (!this.actualModelObserved || !equal(this.model, this.actualModel) || this.inputTokens === null || this.outputTokens === null) {
      return null;
    }
    const total = this.inputTokens + this.outputTokens;
    return total > 18446744073709551615n ? null : total;
  }
}

export interface WindowUsageObservation {
  sourceWatermark: bigint;
  rollbackEpoch: bigint;
  sample: WindowUsageSample;
}
export type WindowUsageStatus = 'observed' | 'estimated' | 'unknown' | 'stale';

export interface WindowUsageResponse {
  schemaVersion: number;
  conversationId: string;
  model: ModelIdentity;
  windowId: string | null;
  watermark: bigint;
  rollbackEpoch: bigint;
  status: WindowUsageStatus;
  currentTokens: bigint | null;
  observation: WindowUsageObservation | null;
}
const opt = (item: Shape): Shape => ({ kind: 'option', item });
const ref = (serde: Serde<unknown>): Shape => ({ kind: 'ref', resolve: () => serde.shape });
const SampleSerde = defineSerde<Sample>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    turnId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    windowId: { shape: opt({ kind: 'uuid' }) },
    model: { shape: ref(ModelIdentitySerde) },
    actualModel: { shape: ref(ModelIdentitySerde) },
    actualModelObserved: { shape: { kind: 'bool' }, default: true },
    inputTokens: { shape: opt({ kind: 'u64' }) },
    outputTokens: { shape: opt({ kind: 'u64' }) },
    estimatedTokens: { shape: opt({ kind: 'u64' }) },
    budget: { shape: opt(ref(CompactionBudgetSerde)) },
    scope: { shape: ref(AutoCompactionScopeSerde) },
  },
});
export const WindowUsageSampleSerde: Serde<WindowUsageSample> = {
  shape: SampleSerde.shape,
  encode: value => SampleSerde.encode(value),
  decode: bytes => new WindowUsageSample(SampleSerde.decode(bytes)),
};
const ObservationSerde = defineSerde<WindowUsageObservation>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    sourceWatermark: { shape: { kind: 'u64' } },
    rollbackEpoch: { shape: { kind: 'u64' } },
    sample: { shape: SampleSerde.shape },
  },
});
export const WindowUsageObservationSerde: Serde<WindowUsageObservation> = {
  shape: ObservationSerde.shape,
  encode: value => ObservationSerde.encode(value),
  decode: bytes => {
    const value = ObservationSerde.decode(bytes);
    return { ...value, sample: new WindowUsageSample(value.sample) };
  },
};
export const WindowUsageStatusSerde = defineSerde<WindowUsageStatus>({
  kind: 'enum',
  variants: ['observed', 'estimated', 'unknown', 'stale'].map(name => ({
    name,
    shape: { kind: 'unit' },
    unit: true,
  })),
});
export const WindowUsageResponseSerde = defineSerde<WindowUsageResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    model: { shape: ref(ModelIdentitySerde) },
    windowId: { shape: opt({ kind: 'uuid' }) },
    watermark: { shape: { kind: 'u64' } },
    rollbackEpoch: { shape: { kind: 'u64' } },
    status: { shape: WindowUsageStatusSerde.shape },
    currentTokens: { shape: opt({ kind: 'u64' }) },
    observation: { shape: opt(ObservationSerde.shape) },
  },
});

export function validateSample(sample: WindowUsageSample): boolean {
  return WindowUsageSample.prototype.validate.call(sample);
}

export function observedTokens(sample: WindowUsageSample): bigint | null {
  return WindowUsageSample.prototype.observedTokens.call(sample);
}
