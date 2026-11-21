import {join as joinFixturePath} from 'node:path';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
/** All six original calibration_runner_tests.rs cases and full synthetic helpers. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {selectScenarios, calibrationMessages, buildRunCase, readFixture, evidenceItems, measuredUsage} from '../../../../src/ai/calibration-runner.mts';
import type {CalibrationPricing, Scenario, ScenarioFixture} from '../../../../src/ai/calibration-runner.mts';
import type {ProviderUsage} from '../../../../src/ai/provider/model.mts';
import {json} from '../provider-original/fixture.mts';

function scenarioWithId(id: string): Scenario {
  return {id, language: 'en', category: 'selection_explanation', source: 'Calibration compares predicted probabilities with observed frequencies.', query: 'Explain calibration.', expected: {requiredSignals: ['hidden expected signal']}};
}
function scenario(): Scenario {return scenarioWithId('case-1');}
function validResponse() {
  return {kind: 'calibration_case_v2', schemaVersion: 2n, observedAnswerability: 'answerable', statements: [{text: 'Calibration compares predictions and outcomes.', isSourceStatement: true, evidenceIds: ['source-01']}]};
}
function defaultUsage(): ProviderUsage {return {inputTokens: null, outputTokens: null, cacheHitTokens: null, cacheMissTokens: null};}

test('case_selector_runs_exactly_one_known_case_and_rejects_unknown_before_provider', () => {
  const fixture: ScenarioFixture = {fixtureVersion: 1n, license: 'synthetic', privacy: 'synthetic', annotationStatus: 'pending_human_review', cases: [scenarioWithId('selection-zh'), scenarioWithId('selection-en')]};
  const selected = selectScenarios(fixture, 'selection-zh'); assert.equal(selected.length, 1); assert.equal(selected[0]?.id, 'selection-zh');
  assert.throws(() => selectScenarios(fixture, 'missing-case')); assert.equal(selectScenarios(fixture, null).length, 2);
});
test('prompt_stays_blind_to_expected_labels', () => {
  const prompt = calibrationMessages(scenario()).map(message => message.content).join('\n');
  assert.ok(prompt.includes('Explain calibration.')); assert.ok(prompt.includes('source-01')); assert.ok(prompt.includes('Cite only provided evidence IDs'));
  assert.ok(!prompt.includes('evidenceQuotes')); assert.ok(!prompt.includes('hidden expected signal'));
});
test('response_decoder_maps_known_evidence_ids_to_verbatim_source_and_rejects_unknown_fields', () => {
  const valid = validResponse(), runCase = buildRunCase(scenario(), json(valid), 15n, defaultUsage(), null);
  assert.equal(runCase.statements[0]?.evidence[0]?.verifierSupport, 'not_run');
  assert.equal(runCase.statements[0]?.evidence[0]?.quote, 'Calibration compares predicted probabilities with observed frequencies.');
  const unsupported = structuredClone(valid), unsupportedStatement = unsupported.statements[0]; assert.ok(unsupportedStatement); unsupportedStatement.evidenceIds = ['source-99'];
  assert.throws(() => buildRunCase(scenario(), json(unsupported), 15n, defaultUsage(), null));
  const duplicate = structuredClone(valid), duplicateStatement = duplicate.statements[0]; assert.ok(duplicateStatement); duplicateStatement.evidenceIds = ['source-01', 'source-01'];
  assert.throws(() => buildRunCase(scenario(), json(duplicate), 15n, defaultUsage(), null));
  const unknown = {...valid, rawReasoning: 'must be rejected'};
  assert.throws(() => buildRunCase(scenario(), json(unknown), 15n, defaultUsage(), null));
});
test('frozen_v2_fixture_has_a_bounded_exact_evidence_inventory', async () => {
  const path = joinFixturePath(testRepositoryRoot(), 'tests/fixtures/ai/cases/m0-cases-v2.json');
  const fixture = await readFixture(path); assert.equal(fixture.cases.length, 48);
  for (const scenario of fixture.cases) {
    const evidence = evidenceItems(scenario); assert.ok(evidence.length > 0); assert.ok(evidence.length <= 64);
    assert.ok(evidence.every(item => item.quote !== '' && Array.from(item.quote).length <= 1500 && scenario.source.includes(item.quote)));
  }
});
test('evidence_items_split_sentences_without_splitting_decimal_values', () => {
  const input = {...scenario(), source: 'The threshold is 0.4. 第二句说明证据；Third sentence!'}, evidence = evidenceItems(input);
  assert.equal(evidence.length, 3); assert.equal(evidence[0]?.id, 'source-01'); assert.equal(evidence[0]?.quote, 'The threshold is 0.4.');
  assert.equal(evidence[1]?.quote, '第二句说明证据；'); assert.equal(evidence[2]?.quote, 'Third sentence!'); assert.ok(evidence.every(item => input.source.includes(item.quote)));
});
test('pricing_is_explicit_overflow_checked_and_rounded_up_to_microusd', () => {
  const usage: ProviderUsage = {inputTokens: 30n, outputTokens: 10n, cacheHitTokens: 20n, cacheMissTokens: 10n};
  const pricing: CalibrationPricing = {inputMicrousdPerMillion: 100000n, cacheHitMicrousdPerMillion: 10000n, cacheMissMicrousdPerMillion: 100000n, outputMicrousdPerMillion: 200000n, costBasis: 'synthetic pricing snapshot'};
  const measured = measuredUsage(usage, pricing); assert.equal(measured.estimatedCostMicrousd, 4n); assert.equal(measured.costBasis, 'synthetic pricing snapshot');
  const missing = measuredUsage(defaultUsage(), pricing); assert.equal(missing.estimatedCostMicrousd, null); assert.equal(missing.costBasis, null);
});
