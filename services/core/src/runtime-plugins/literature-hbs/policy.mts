// Original literature_hbs/policy.rs. Ordered call-prefix replay; never reuse a later equal slot.
import {isDeepStrictEqual} from 'node:util';
import {encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {CandidateValidationError} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import type {EditableTemplateInputV1} from '@research-assistant/workbench-backend-sdk/editable-template';
import type {UnreviewedSelectionInputV1} from '@research-assistant/workbench-backend-sdk/review-selection';
import type {StructuredValidationInputV1} from '@research-assistant/workbench-backend-sdk/structured-validation';
import type {SerdeResult} from '@research-assistant/workbench-backend-sdk/serde';
import {AiError} from '../../ai/error.mts';
import type {AiEvidenceBundle} from '../../ai/candidate-contracts.mts';
import {Flow, Failure, FailureCause, type DecisionOrigin} from '../../ai/structured-resource-validation/flow.mts';
import type {HbsNeed, HbsSources} from '../../hbs-storage/boundary.mts';
import type {HbsReadingEvidenceResources} from './resources.mts';
type CachedDecision = {kind: 'validation'; input: StructuredValidationInputV1; result: SerdeResult<unknown, CandidateValidationError>; origin: DecisionOrigin}
  | {kind: 'editableTemplate'; input: EditableTemplateInputV1; result: SerdeResult<unknown, string>; origin: DecisionOrigin}
  | {kind: 'unreviewed'; input: UnreviewedSelectionInputV1; selected: readonly string[]};
export class PrefixPolicy {
  private slots: CachedDecision[] = []; private cursor = 0;
  restart(): void {this.cursor = 0;}
  store(slot: bigint, input: StructuredValidationInputV1, result: SerdeResult<unknown, CandidateValidationError>, origin: DecisionOrigin): boolean {if (slot !== BigInt(this.slots.length)) return false; this.slots.push({kind: 'validation', input, result, origin}); return true;}
  storeSelection(slot: bigint, input: UnreviewedSelectionInputV1, selected: readonly string[]): boolean {if (slot !== BigInt(this.slots.length)) return false; this.slots.push({kind: 'unreviewed', input, selected}); return true;}
  storeTemplate(slot: bigint, input: EditableTemplateInputV1, result: SerdeResult<unknown, string>, origin: DecisionOrigin): boolean {if (slot !== BigInt(this.slots.length)) return false; this.slots.push({kind: 'editableTemplate', input, result, origin}); return true;}
  validateEditableTemplate(value: unknown): unknown {
    const input: EditableTemplateInputV1 = {candidateJson: new TextDecoder().decode(encodeCanonicalJsonValue(value as JsonValue))};
    const slot = this.cursor++, cached = this.slots[slot];
    if (cached?.kind === 'editableTemplate' && isDeepStrictEqual(cached.input, input)) {
      if ('Ok' in cached.result) return structuredClone(cached.result.Ok);
      throw Flow.fail(new Failure(new AiError('InvalidInput', cached.result.Err), FailureCause.NativeRejection({...cached.origin})));
    }
    this.slots.length = slot; throw Flow.need<AiError, HbsNeed>({kind: 'editableTemplate', slot: BigInt(slot), input});
  }
  validate(kind: string, value: unknown, evidence: AiEvidenceBundle): unknown {
    const input: StructuredValidationInputV1 = {target: kind === 'portrait' ? 'portrait' : 'overview', candidateJson: new TextDecoder().decode(encodeCanonicalJsonValue(value as JsonValue)), evidence: evidence.items.map(item => ({citationKey: item.citationKey, quoteExact: item.quoteExact}))};
    const slot = this.cursor++, cached = this.slots[slot];
    if (cached?.kind === 'validation' && isDeepStrictEqual(cached.input, input)) {
      if ('Ok' in cached.result) return structuredClone(cached.result.Ok);
      throw Flow.fail(new Failure(AiError.fromCandidateValidation(cached.result.Err), FailureCause.NativeRejection({...cached.origin})));
    }
    this.slots.length = slot; throw Flow.need<AiError, HbsNeed>({kind: 'structured', slot: BigInt(slot), input});
  }
  selectUnreviewed(input: UnreviewedSelectionInputV1): readonly string[] {
    const slot = this.cursor++, cached = this.slots[slot];
    if (cached?.kind === 'unreviewed' && isDeepStrictEqual(cached.input, input)) return [...cached.selected];
    this.slots.length = slot; throw {kind: 'unreviewed', slot: BigInt(slot), input} satisfies HbsNeed;
  }
}
export class RuntimeHbsSources implements HbsSources<HbsNeed, PrefixPolicy> {
  readonly policy = new PrefixPolicy(); reading: HbsReadingEvidenceResources | null = null;
  policyOnly(): PrefixPolicy {return this.policy;}
  require() {if (this.reading === null) throw Flow.need<string, HbsNeed>({kind: 'sources'}); return {policy: this.policy, reading: this.reading};}
  eagerValidationSources(): boolean {return false;} explicitSettlement(): boolean {return true;}
}
