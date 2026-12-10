// Original skills.rs and skills/policy.rs complete tests. Codex e363b08c, Copyright 2025 OpenAI, Apache-2.0.
import test from 'node:test';
import assert from 'node:assert/strict';
import {parseDocument, SkillParseError} from '../../../../src/agent/skills.mts';
import {apply} from '../../../../src/agent/skills/policy.mts';
const parse = (text: string) => parseDocument('project', 'proofread/SKILL.md', 'proofread', Buffer.from(text));
const parsedError = (kind: 'Invalid' | 'Encoding' | 'Budget') => (cause: unknown) => cause instanceof SkillParseError && cause.kind === kind;
const skill = () => parseDocument('workspace', 'review/SKILL.md', 'review', Buffer.from('---\ndescription: Review\n---\nBody'));

test('folded_metadata_crlf_body_and_exact_version_are_preserved', () => {
  const text = '---\r\ndescription: >-\r\n  Check prose\r\n  for clarity.\r\n---\r\nUse exact terminology.\r\n', first = parse(text);
  assert.equal(first.descriptor.name, 'proofread'); assert.equal(first.descriptor.description, 'Check prose for clarity.'); assert.equal(first.loaded.body, 'Use exact terminology.\r\n');
  assert.deepEqual(first.loaded.identity, first.descriptor.identity); assert.notEqual(first.descriptor.identity.revision, parse(`${text}\n`).descriptor.identity.revision);
});
test('rejects_duplicate_missing_or_expanding_metadata_without_echoing_values', () => {
  for (const text of ['description: x\nbody', '---\ndescription: x', '---\nname: x\n---\nbody', '---\ndescription: first\ndescription: second\n---\nbody', '---\ndescription: &a private\nname: *a\n---\nbody', '---\ndescription: !include private-file\n---\nbody', '---\ndescription: [PRIVATE, VALUE]\n---\nbody', '---\ndescription: x\n---\n']) {
    assert.throws(() => parse(text), (cause: unknown) => parsedError('Invalid')(cause) && cause instanceof Error && !cause.toString().includes('PRIVATE'));
  }
  assert.throws(() => parseDocument('p', 's', 'n', Buffer.from([0xff])), parsedError('Encoding'));
  assert.throws(() => parseDocument('p', 's', 'n', Buffer.alloc(1024 * 1024 + 1, 0x20)), parsedError('Budget'));
});
test('unrelated_metadata_does_not_register_permissions_or_tools', () => {
  const value = parse('---\nname: proofread\ndescription: Review writing\nallowed-tools: [shell, network]\n---\nRead carefully.'), metadata = JSON.stringify(value.descriptor);
  assert.equal(metadata.includes('shell'), false); assert.equal(metadata.includes('network'), false);
});
test('nested_unknown_metadata_and_large_headers_still_obey_budgets', () => {
  const nested = `---\ndescription: Valid\nextra: ${'['.repeat(40)}0${']'.repeat(40)}\n---\nBody`;
  assert.throws(() => parse(nested), parsedError('Invalid')); assert.throws(() => parse(`---\ndescription: ${'a'.repeat(65536)}\n---\nBody`), parsedError('Budget'));
});
test('policy_disables_implicit_loading_and_versions_even_non_policy_metadata', () => {
  const first = skill(), original = first.descriptor.identity.revision; apply(first, Buffer.from('policy:\n  allow_implicit_invocation: false\n'));
  assert.equal(first.descriptor.allow_implicit_invocation, false); assert.notEqual(first.descriptor.identity.revision, original); assert.deepEqual(first.loaded.identity, first.descriptor.identity);
  const second = skill(); apply(second, Buffer.from('policy:\n  allow_implicit_invocation: false\n# changed\n')); assert.notDeepEqual(first.loaded.identity, second.loaded.identity);
  const defaults = skill(); apply(defaults, Buffer.from('policy: {}\ndependencies: {tools: []}')); assert.equal(defaults.descriptor.allow_implicit_invocation, true);
});
test('invalid_or_expanding_policy_is_rejected', () => {
  for (const bytes of [Buffer.from('policy: {allow_implicit_invocation: yes}'), Buffer.from('policy: {allow_implicit_invocation: true, allow_implicit_invocation: false}'), Buffer.from('policy: &policy {}\nother: *policy'), Buffer.from('policy: !include secret'), Buffer.from([0xff])]) assert.throws(() => apply(skill(), bytes));
});
