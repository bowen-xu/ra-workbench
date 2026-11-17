// Original core/ai/provider/fixture.rs, Workbench c54f796. Original deterministic fixture provider.
import {setTimeout as delay} from 'node:timers/promises';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {decodeJsonValue, encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {GenerationProvider} from './index.mts';
import {CancellationSignal} from './cancellation.mts';
import {ProviderError, type ProviderErrorKind, type GenerationRequest, type GenerationResponse, type ProviderCapabilities} from './model.mts';
import {DEFAULT_CONTENT, OVERVIEW_CONTENT, SELECTION_CONTENT} from './fixture-content.mts';
type ObjectValue = {[key: string]: JsonValue};
function object(raw: string): ObjectValue | undefined {
  try {const value = decodeJsonValue(new TextEncoder().encode(raw)); return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;} catch {return undefined;}
}
function record(value: JsonValue | undefined): ObjectValue | undefined {return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;}
function text(value: JsonValue | undefined): string | undefined {return typeof value === 'string' ? value : undefined;}
function encoded(value: JsonValue): string {return new TextDecoder().decode(encodeCanonicalJsonValue(value));}
function researchCandidateContent(request: GenerationRequest): string | undefined {
  const prompt = request.messages.map(message => object(message.content)).find(value => value?.task === 'reference_record_candidate_v1' || value?.task === 'derived_research_view_v1');
  if (prompt === undefined || !Array.isArray(prompt.evidence)) return undefined;
  const first = record(prompt.evidence[0]); if (first === undefined) return undefined;
  if (prompt.task === 'reference_record_candidate_v1') {
    const rawText = text(first.quoteExact), citationKey = text(first.citationKey); if (rawText === undefined || citationKey === undefined) return undefined;
    return encoded({kind: prompt.task, schemaVersion: 1n, rawText, evidenceItemIds: [citationKey], fields: [{name: 'title', value: rawText, evidenceItemIds: [citationKey]}],
      uncertainties: ['Fixture cannot verify bibliographic identity or DOI.']});
  }
  const firstKey = text(first.citationKey), secondKey = text(record(prompt.evidence[1])?.citationKey), viewKind = text(prompt.viewKind), title = text(prompt.title), scopeNote = text(prompt.scopeNote);
  if (firstKey === undefined || secondKey === undefined || viewKind === undefined || title === undefined || scopeNote === undefined) return undefined;
  const hypothesis = viewKind === 'gap_hypothesis' || viewKind === 'innovation_hypothesis';
  return encoded({kind: prompt.task ?? null, schemaVersion: 1n, viewKind, title, scopeNote, items: [{id: 'derived_1',
    text: hypothesis ? '所选证据提示一个仍需扩大检索和人工核验的工作假设。' : '所选来源形成一条需要人工核对的跨文献综合。',
    epistemicRole: hypothesis ? 'hypothesis' : 'synthesis', evidenceItemIds: hypothesis ? [firstKey] : [firstKey, secondKey], hasConflict: false}]});
}
function suggestionContent(request: GenerationRequest): string | undefined {
  const task = request.messages.map(message => object(message.content)).map(value => text(value?.task)).find(value => value !== undefined);
  let suggestion: ObjectValue;
  switch (task) {
    case 'concept_suggestion_v1': suggestion = {id: 'concept_1', term: '稀疏门控', explanation: '证据描述了每次只激活部分专家的路由机制。', disambiguation: '混合专家模型中的路由机制', domain: '机器学习', epistemicRole: 'source_paraphrase', evidenceItemIds: ['ev-page-1']}; break;
    case 'definition_suggestion_v1': suggestion = {id: 'definition_1', term: '稀疏门控', statement: '稀疏门控在一次计算中选择部分专家。', epistemicRole: 'source_paraphrase', evidenceItemIds: ['ev-page-1']}; break;
    case 'relation_suggestion_v1': suggestion = {id: 'relation_1', subjectTerm: '稀疏门控', predicateKind: 'related_to', objectTerm: '混合专家', epistemicRole: 'source_paraphrase', evidenceItemIds: ['ev-page-1']}; break;
    case 'attention_suggestion_v1': suggestion = {id: 'attention_1', title: '关注路由与负载均衡', reason: '该约束可能影响专家利用率，值得回到原文核对。', priority: 'high', evidenceItemIds: ['ev-page-1']}; break;
    default: return undefined;
  }
  return encoded({kind: task, schemaVersion: 1n, suggestions: [suggestion]});
}
function profiledOverviewContent(request: GenerationRequest): string | undefined {
  const prompt = request.messages.map(message => object(message.content)).find(value => value?.profileId === 'reviewed_profile_composition_v1');
  if (prompt === undefined || !Object.hasOwn(prompt, 'profileRefs') || !Array.isArray(prompt.requiredFields)) return undefined;
  const fields: JsonValue[] = [];
  for (const [index, field] of prompt.requiredFields.entries()) {
    if (typeof field !== 'string') return undefined;
    fields.push(index === 0 ? {field, status: 'partial', statements: [{id: `profile_field_${index}`, text: '当前冻结证据为该画像字段提供了需要人工核对的线索。', epistemicRole: 'source_paraphrase', evidenceItemIds: ['ev-page-1']}]}
      : {field, status: 'not_found', statements: []});
  }
  return encoded({kind: 'paper_overview_unit_v1', schemaVersion: 1n, profileId: 'reviewed_profile_composition_v1', profileRefs: prompt.profileRefs ?? null, fields});
}
export type FixtureBehavior = {readonly kind: 'delayed'; readonly content: string; readonly delayMs: bigint} | {readonly kind: 'failure'; readonly failure: ProviderErrorKind};
export class FixtureGenerationProvider implements GenerationProvider {
  private constructor(private readonly content = DEFAULT_CONTENT, private readonly delayMs: bigint | null = null, private readonly failure: ProviderErrorKind | null = null) {}
  static default(): FixtureGenerationProvider {return new FixtureGenerationProvider();}
  static withBehavior(behavior: FixtureBehavior): FixtureGenerationProvider {return behavior.kind === 'delayed' ? new FixtureGenerationProvider(behavior.content, behavior.delayMs) : new FixtureGenerationProvider('', null, behavior.failure);}
  capabilities(): ProviderCapabilities {return {providerId: 'fixture-generation', providerKind: 'generation', isCloud: false, supportsStructuredOutput: true,
    supportsStreaming: false, supportsCancellation: true, supportsUsage: true, supportsVisionInput: false};}
  async generate(request: GenerationRequest, cancellation: CancellationSignal): Promise<GenerationResponse> {
    if (cancellation.isCancelled()) throw new ProviderError('Canceled'); if (this.failure !== null) throw new ProviderError(this.failure);
    if (this.delayMs !== null) {
      const controller = new AbortController(); let pending: Promise<void> | undefined;
      const result = await cancellation.race({run: signal => pending = delay(Number(this.delayMs), undefined, {signal: AbortSignal.any([signal, controller.signal])}),
        [Symbol.asyncDispose]: async () => {controller.abort(); if (pending !== undefined) await Promise.allSettled([pending]);}});
      if (!result.ok) throw new ProviderError('Canceled');
    }
    const selection = request.messages.some(message => message.content.includes('selection_explanation_v1')), overview = request.messages.some(message => message.content.includes('paper_overview_unit_v1'));
    const research = researchCandidateContent(request), suggestion = suggestionContent(request), defaults = this.content.includes('provider_diagnostic_v1');
    const content = research !== undefined && defaults ? research : suggestion !== undefined && defaults ? suggestion : overview && defaults ? profiledOverviewContent(request) ?? OVERVIEW_CONTENT
      : selection && defaults ? SELECTION_CONTENT : this.content;
    return {modelId: request.modelId, content, usage: {inputTokens: 12n, outputTokens: 8n, cacheHitTokens: 0n, cacheMissTokens: 12n}};
  }
}
