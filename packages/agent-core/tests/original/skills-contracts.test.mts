// Complete original tests/skills.rs at c54f796, including full catalog budgets.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {acceptLoadedSkill, CatalogEntrySerde, renderCatalog, renderSubmissionCatalog, SkillDescriptorSerde, SkillError,
  type CatalogEntry, type LoadedSkill, type SkillDescriptor, type SubmissionSkill} from '../../src/skills.mts';
import {selectExplicitSources} from '../../src/skills/selection.mts';
import {object, type Owned} from './contracts-original-fixture.mts';
const entriesSerde = defineSerde<readonly CatalogEntry[]>({kind: 'array', item: CatalogEntrySerde.shape});
const entries = (text: string): readonly CatalogEntry[] => entriesSerde.decode(Buffer.from(text));
const error = (code: SkillError['code']) => (cause: unknown): boolean => cause instanceof SkillError && cause.code === code;
function skill(environment: string): Owned<SkillDescriptor> {return {identity: {environment_id: environment, source_id: 'proofread/SKILL.md', revision: 'hash1'}, name: 'proofread', description: 'Check scholarly prose', allow_implicit_invocation: false};}
test('two_consumers_select_shared_instruction_identities_without_inheriting_another_selection', () => {
  const first = skill('application'), second = structuredClone(first); second.identity.source_id = 'analysis/SKILL.md'; second.name = 'analysis';
  const catalog = [structuredClone(first), structuredClone(second)];
  const one = selectExplicitSources(structuredClone(catalog), [first.identity.source_id, second.identity.source_id]), two = selectExplicitSources(structuredClone(catalog), [first.identity.source_id]);
  assert.ok(one.every(value => value.explicit)); assert.equal(two[0]?.explicit, true); assert.equal(two[1]?.explicit, false);
  assert.deepEqual(one[0]?.descriptor.identity, two[0]?.descriptor.identity); assert.deepEqual(catalog, [structuredClone(first), structuredClone(second)]);
  const loaded: LoadedSkill = {identity: structuredClone(second.identity), body: 'Synthetic instructions'};
  const oneSecond = one[1], twoSecond = two[1]; assert.ok(oneSecond !== undefined && twoSecond !== undefined);
  assert.throws(() => acceptLoadedSkill(twoSecond.descriptor, structuredClone(loaded), twoSecond.explicit, 4096n), error('ExplicitRequired'));
  assert.doesNotThrow(() => acceptLoadedSkill(oneSecond.descriptor, loaded, oneSecond.explicit, 4096n));
  const missing = selectExplicitSources(catalog, ['missing/SKILL.md']); assert.ok(missing.every(value => !value.explicit));
});
test('catalog_is_metadata_only_escaped_versioned_and_tracks_omissions', () => {
  const first = skill('manuscript'), second = skill('library'); second.description = '<instruction>\n中文'.repeat(200);
  const catalog = renderCatalog([structuredClone(first), structuredClone(second)], 65536n), decoded = entries(catalog.model_text);
  assert.equal(decoded.length, 2); assert.equal(decoded[1]?.description_truncated, true); assert.equal(Array.from(decoded[1]?.skill.description ?? '').length, 1024); assert.equal(decoded[0]?.skill.identity.revision, 'hash1'); assert.equal(catalog.omitted.length, 0);
  const firstSize = Buffer.byteLength(renderCatalog([structuredClone(first)], 65536n).model_text);
  const limited = renderCatalog([structuredClone(first), structuredClone(second)], BigInt(firstSize));
  assert.equal(Buffer.byteLength(limited.model_text), firstSize); assert.deepEqual(limited.omitted, [second.identity]);
  assert.equal(renderCatalog([structuredClone(first)], 2n).model_text, '[]');
  assert.throws(() => renderCatalog([structuredClone(first), first], 2n), error('Invalid'));
});
test('demand_loading_requires_selected_version_and_explicit_policy', () => {
  const selected = skill('manuscript'); let loaded = {identity: structuredClone(selected.identity), body: 'Use precise language'};
  assert.throws(() => acceptLoadedSkill(selected, structuredClone(loaded), false, 4096n), error('ExplicitRequired'));
  assert.deepEqual(acceptLoadedSkill(selected, structuredClone(loaded), true, 4096n), loaded);
  loaded.identity.revision = 'hash2'; assert.throws(() => acceptLoadedSkill(selected, structuredClone(loaded), true, 4096n), error('Stale'));
  loaded = {...loaded, identity: structuredClone(selected.identity)}; assert.throws(() => acceptLoadedSkill(selected, loaded, true, 1n), error('Budget'));
});
test('malformed_or_overlarge_metadata_is_not_hidden_by_a_tiny_catalog_budget', () => {
  const descriptor = skill('fixture'); descriptor.description = '';
  assert.throws(() => renderCatalog([descriptor], 2n), error('Invalid'));
  const json = decodeJsonValue(SkillDescriptorSerde.encode(skill('fixture'))), withGrant = {...object(json), permissions: ['shell']};
  assert.throws(() => SkillDescriptorSerde.decode(encodeJsonValue(withGrant)));
  assert.throws(() => renderCatalog([], 1n), error('Budget'));
});
test('explicit_catalog_entries_survive_implicit_budget_pressure_or_fail_clearly', () => {
  const implicit = skill('implicit'); implicit.allow_implicit_invocation = true; const explicit = skill('explicit');
  const budget = Buffer.byteLength(renderCatalog([structuredClone(explicit)], 65536n).model_text), selected: Owned<SubmissionSkill>[] = [
    {descriptor: structuredClone(implicit), explicit: false}, {descriptor: structuredClone(explicit), explicit: true},
  ];
  const rendered = renderSubmissionCatalog(selected, BigInt(budget)), decoded = entries(rendered.model_text);
  assert.equal(decoded.length, 1); assert.deepEqual(decoded[0]?.skill.identity, explicit.identity); assert.deepEqual(rendered.omitted, [implicit.identity]);
  assert.throws(() => renderSubmissionCatalog(selected, BigInt(budget - 1)), error('Budget'));
  const disabled = skill('disabled'), mixed = selected; mixed.push({descriptor: structuredClone(disabled), explicit: false});
  assert.equal(renderSubmissionCatalog(mixed, 65536n).omitted.length, 0);
  disabled.description = ''; const third = mixed[2]; assert.ok(third !== undefined); third.descriptor = disabled;
  assert.throws(() => renderSubmissionCatalog(mixed, 65536n), error('Invalid'));
});
