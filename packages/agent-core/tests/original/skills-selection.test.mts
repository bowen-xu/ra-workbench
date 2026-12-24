// Original skills/selection.rs inline tests, c54f796; run after the whole-source pass.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {selectExplicit, selectExplicitSources, selectInputs} from '../../src/skills/selection.mts';
import type {SkillDescriptor} from '../../src/skills.mts';
import type {UserInput} from '../../src/user-input.mts';
function skill(name: string, source: string): SkillDescriptor {
  return {identity: {environment_id: 'workspace', source_id: source, revision: 'v1'}, name,
    description: 'Review', allow_implicit_invocation: false};
}
test('structured_mentions_preserve_order_and_distinguish_same_names', () => {
  const a = skill('review', 'application/review/SKILL.md'), b = {...skill('review', 'workspace/review/SKILL.md'),
    identity: {environment_id: 'workspace', source_id: 'workspace/review/SKILL.md', revision: 'v1'}};
  const mentions: UserInput[] = [b, a, b].map(entry => ({type: 'skill', name: entry.name, identity: entry.identity}));
  const selected = selectInputs([a, b], '@review @review', mentions);
  assert.deepEqual(selected[0]?.descriptor.identity, b.identity); assert.deepEqual(selected[1]?.descriptor.identity, a.identity);
  assert.ok(selected.every(skill => skill.explicit)); assert.equal(selectInputs([a], '@review', mentions).length, 1);
  assert.equal(selectInputs([b], '@review', [])[0]?.explicit, false);
});
test('exact_names_links_and_ambiguity_follow_catalog_identity', () => {
  const catalog = [skill('review', 'one/SKILL.md'), skill('other', 'two/SKILL.md')];
  for (const text of ['Use $review.', '($review)', 'Use [$review](one/SKILL.md)', '[$x](skill://one/SKILL.md)']) {
    const selected = selectExplicit(catalog, text); assert.equal(selected[0]?.explicit, true); assert.equal(selected[1]?.explicit, false);
  }
  for (const text of ['$review_extra', '$reviews', '[$review](https://example.com)', '[$review](missing/SKILL.md)', 'review']) {
    assert.equal(selectExplicit(catalog, text)[0]?.explicit, false);
  }
  const duplicate = [skill('review', 'one/SKILL.md'), skill('review', 'two/SKILL.md')];
  assert.ok(selectExplicit(duplicate, '$review').every(skill => !skill.explicit));
  const exact = selectExplicit(duplicate, '[$review](two/SKILL.md)');
  assert.equal(exact[0]?.explicit, false); assert.equal(exact[1]?.explicit, true);
});
test('environment_variables_unicode_and_long_dollar_runs_do_not_expand_scope', () => {
  assert.equal(selectExplicit([skill('HOME', 'home/SKILL.md')], '$HOME')[0]?.explicit, false);
  assert.equal(selectExplicit([skill('review', 'review/SKILL.md')], `中文 ${'$'.repeat(10000)} $review`)[0]?.explicit, true);
  assert.equal(selectExplicit([skill('review', 'review/SKILL.md')], `${'x'.repeat(1048577)} $review`)[0]?.explicit, true);
});
test('structured_source_selection_is_exact_and_does_not_fallback_to_names', () => {
  const selected = selectExplicitSources([skill('review', 'one/SKILL.md'), skill('review', 'two/SKILL.md')], ['two/SKILL.md', 'missing/SKILL.md']);
  assert.equal(selected[0]?.explicit, false); assert.equal(selected[1]?.explicit, true);
});
test('structured_source_selection_rejects_unbounded_input', () => {
  assert.throws(() => selectExplicitSources([], ['x'.repeat(1025)]));
});
