import {renderSkillInstructions} from '@research-assistant/agent-core/skills/instructions';
// Original skills/resources/tests.rs and skills/injection.rs. Copyright 2025 OpenAI, Apache-2.0 provenance retained.
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {readDescriptor} from '../../../../src/agent/skills/files.mts';
import {loadResource, type ResourceRequest} from '../../../../src/agent/skills/resources.mts';
import {freezeApplication} from '../../../../src/agent/skills/injection.mts';
import {discover} from '../../../../src/agent/skills/application.mts';
import type {UserInput} from '@research-assistant/agent-core/user-input';
import {unix, allow, canonicalDirectory, instructionFailure, selectionFailure, missing, InstructionReadError, mkfifo} from './fixture.mts';
async function fixture(t: TestContext) {
  const root = await canonicalDirectory(t); await fs.mkdir(path.join(root, 'review/references'), {recursive: true});
  await fs.writeFile(path.join(root, 'review/SKILL.md'), '---\ndescription: Review\n---\nRead references/rules.md'); await fs.writeFile(path.join(root, 'review/references/rules.md'), '引文必须保留。\n');
  const selected = await readDescriptor(root, 'review/SKILL.md', 'project', allow), request: ResourceRequest = {identity: structuredClone(selected.identity), path: 'references/rules.md', expected_revision: null};
  return {root, selected, request};
}
test('resource_revision_is_independent_and_rereads_can_require_it', unix, async t => {
  const {root, selected, request} = await fixture(t), loaded = await loadResource(root, selected, true, request, 1024n, allow);
  assert.equal(loaded.text, '引文必须保留。\n'); assert.deepEqual(loaded.identity, selected.identity); assert.equal(loaded.path, request.path); request.expected_revision = loaded.revision;
  await loadResource(root, selected, true, request, 1024n, allow); await fs.writeFile(path.join(root, 'review/references/rules.md'), 'Changed');
  await assert.rejects(loadResource(root, selected, true, request, 1024n, allow), selectionFailure('Stale')); request.expected_revision = null; assert.equal((await loadResource(root, selected, true, request, 1024n, allow)).text, 'Changed');
  await fs.writeFile(path.join(root, 'review/SKILL.md'), '---\ndescription: Review\n---\nChanged skill'); await assert.rejects(loadResource(root, selected, true, request, 1024n, allow), selectionFailure('Stale'));
});
test('path_and_policy_rejection_happen_before_authorization_or_resource_access', unix, async t => {
  const f = await fixture(t); for (const source of ['', '/etc/passwd', '../rules.md', 'references/../SKILL.md', 'references//rules.md', './SKILL.md', 'C:\\rules.md', 'https://example.org', 'rules.md\0', 'references/']) {
    f.request.path = source; await assert.rejects(loadResource(f.root, f.selected, true, f.request, 1024n, () => assert.fail('invalid path reached filesystem')));
  }
  f.request.path = 'references/rules.md'; const selected = {...f.selected, allow_implicit_invocation: false};
  await assert.rejects(loadResource(f.root, selected, false, f.request, 1024n, () => assert.fail()), selectionFailure('ExplicitRequired'));
  await assert.rejects(loadResource(f.root, selected, true, f.request, 1024n, () => {throw new InstructionReadError('Unauthorized');}), instructionFailure('Unauthorized'));
});
test('resource_files_are_bounded_regular_utf8_and_cannot_follow_links', unix, async t => {
  const {root, selected, request} = await fixture(t), file = path.join(root, 'review/references/rules.md');
  await assert.rejects(loadResource(root, selected, true, request, 1n, allow), selectionFailure('Budget'));
  for (const bytes of [Buffer.from([0xff]), Buffer.from([0])]) {await fs.writeFile(file, bytes); await assert.rejects(loadResource(root, selected, true, request, 1024n, allow));}
  await fs.unlink(file); await assert.rejects(loadResource(root, selected, true, request, 1024n, allow), missing); await fs.symlink(path.join(root, 'review/SKILL.md'), file); await assert.rejects(loadResource(root, selected, true, request, 1024n, allow));
  await fs.symlink(path.join(root, 'review/references'), path.join(root, 'review/linked')); request.path = 'linked/rules.md'; await assert.rejects(loadResource(root, selected, true, request, 1024n, allow));
  request.path = 'pipe'; await mkfifo(path.join(root, 'review/pipe'), 0o400); await assert.rejects(loadResource(root, selected, true, request, 1024n, allow));
});
test('authorized_root_replacement_does_not_redirect_resource_reads', unix, async t => {
  const {root, selected, request} = await fixture(t), moved = `${root}.pinned-skill-root`; t.after(() => fs.rm(moved, {recursive: true, force: true}));
  const result = await loadResource(root, selected, true, request, 1024n, async () => {await fs.rename(root, moved); await fs.mkdir(path.join(root, 'review/references'), {recursive: true}); await fs.writeFile(path.join(root, 'review/references/rules.md'), 'replacement');});
  assert.equal(result.text, '引文必须保留。\n'); await fs.rm(moved, {recursive: true});
});
test('explicit_skill_load_is_version_bound_and_budgeted', unix, async t => {
  const root = await canonicalDirectory(t), directory = path.join(root, '.agents/skills/review'); await fs.mkdir(directory, {recursive: true});
  await fs.writeFile(path.join(directory, 'SKILL.md'), '---\nname: review\ndescription: Review prose\n---\nUse the references.'); const descriptor = (await discover(root)).skills[0]; assert.ok(descriptor);
  const items: UserInput[] = [{type: 'text', text: '@review', textElements: []}, {type: 'skill', name: descriptor.name, identity: structuredClone(descriptor.identity)}];
  const [skills, prompts] = await freezeApplication(root, '@review', items); assert.equal(skills[0]!.explicit, true); assert.equal(prompts.length, 1); assert.ok(renderSkillInstructions(prompts[0]!).includes('Use the references.'));
  assert.deepEqual((await freezeApplication(root, 'ordinary message', []))[1], []); await fs.writeFile(path.join(directory, 'SKILL.md'), '---\ndescription: Changed\n---\nNew version');
  assert.deepEqual((await freezeApplication(root, '@review', items))[1], []); await fs.writeFile(path.join(directory, 'SKILL.md'), `---\ndescription: Review\n---\n${'a'.repeat(1_048_577)}`); await assert.rejects(freezeApplication(root, '$review', []));
});
