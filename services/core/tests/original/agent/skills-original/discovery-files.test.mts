/** Original skills/discovery.rs two tests and skills/files.rs four tests, full filesystem fixtures. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {discover} from '../../../../src/agent/skills/discovery.mts';
import {readDescriptor, loadSelected} from '../../../../src/agent/skills/files.mts';
import {unix, allow, canonicalDirectory, skill, writeProofread, instructionFailure, selectionFailure, missing, InstructionReadError, mkfifo} from './fixture.mts';
test('finds_sorted_nested_metadata_with_explicit_rejections_and_no_links', unix, async t => {
  const root = await canonicalDirectory(t); for (const folder of ['zeta', 'alpha/nested', '.hidden', 'invalid']) await skill(root, folder);
  await fs.writeFile(path.join(root, 'invalid/SKILL.md'), 'invalid YAML document'); await fs.symlink(path.join(root, 'zeta'), path.join(root, 'linked'));
  const result = await discover(root, 'project', 3, allow); assert.deepEqual(result.skills.map(value => value.identity.source_id), ['alpha/nested/SKILL.md', 'zeta/SKILL.md']);
  assert.equal(result.rejected.length, 1); assert.equal(result.rejected[0]![0], 'invalid/SKILL.md'); assert.equal((await discover(root, 'project', 1, allow)).skills.length, 1);
});
test('pins_authorized_root_and_rejects_unbounded_catalog', unix, async t => {
  const parent = await canonicalDirectory(t), root = path.join(parent, 'root'); await skill(root, 'original');
  const result = await discover(root, 'project', 1, async () => {await fs.rename(root, path.join(parent, 'moved')); await skill(root, 'replacement');}); assert.equal(result.skills[0]!.name, 'original');
  await assert.rejects(discover(root, 'project', 1, () => {throw new InstructionReadError('Unauthorized');}), instructionFailure('Unauthorized'));
  for (let index = 0; index < 256; index++) await skill(root, `skill-${index}`); await assert.rejects(discover(root, 'project', 1, allow), instructionFailure('Budget'));
});
test('loads_selected_version_and_rejects_edit_revocation_and_missing_source', unix, async t => {
  const root = await canonicalDirectory(t); await writeProofread(root, 'Original body'); const selected = await readDescriptor(root, 'proofread/SKILL.md', 'project', allow); assert.equal(selected.name, 'proofread');
  assert.equal((await loadSelected(root, selected, true, 4096n, allow)).body, 'Original body');
  await assert.rejects(loadSelected(root, selected, true, 4096n, () => {throw new InstructionReadError('Unauthorized');}), instructionFailure('Unauthorized'));
  await writeProofread(root, 'Changed body'); await assert.rejects(loadSelected(root, selected, true, 4096n, allow), selectionFailure('Stale'));
  await fs.unlink(path.join(root, 'proofread/SKILL.md')); await assert.rejects(loadSelected(root, selected, true, 4096n, allow), missing);
});
test('sidecar_is_required_by_frozen_version_and_cannot_be_a_link', unix, async t => {
  const root = await canonicalDirectory(t); await writeProofread(root, 'Original body'); await fs.mkdir(path.join(root, 'proofread/agents'));
  const sidecar = path.join(root, 'proofread/agents/openai.yaml'); await fs.writeFile(sidecar, 'policy: {allow_implicit_invocation: false}');
  const selected = await readDescriptor(root, 'proofread/SKILL.md', 'project', allow); assert.equal(selected.allow_implicit_invocation, false);
  await assert.rejects(loadSelected(root, selected, false, 4096n, allow), selectionFailure('ExplicitRequired')); assert.equal((await loadSelected(root, selected, true, 4096n, allow)).body, 'Original body');
  await fs.unlink(sidecar); await assert.rejects(loadSelected(root, selected, true, 4096n, allow), selectionFailure('Stale')); await fs.symlink(path.join(root, 'proofread/SKILL.md'), sidecar);
  await assert.rejects(readDescriptor(root, 'proofread/SKILL.md', 'project', allow));
});
test('explicit_policy_is_checked_before_reading_source', unix, async t => {
  const root = await canonicalDirectory(t); await writeProofread(root, 'Original body'); const selected = {...await readDescriptor(root, 'proofread/SKILL.md', 'project', allow), allow_implicit_invocation: false};
  await fs.rm(path.join(root, 'proofread'), {recursive: true}); await assert.rejects(loadSelected(root, selected, false, 4096n, () => assert.fail('implicit policy must reject before source authorization')), selectionFailure('ExplicitRequired'));
  await assert.rejects(loadSelected(root, selected, true, 4096n, allow), missing);
});
test('pins_root_and_rejects_links_fifo_and_parent_traversal', unix, async t => {
  const container = await canonicalDirectory(t), root = path.join(container, 'catalog'); await writeProofread(root, 'Original');
  const selected = await readDescriptor(root, 'proofread/SKILL.md', 'project', async () => {await fs.rename(root, path.join(container, 'original')); await writeProofread(root, 'Replacement');});
  assert.equal((await loadSelected(path.join(container, 'original'), selected, true, 4096n, allow)).body, 'Original');
  await assert.rejects(readDescriptor(root, '../original/proofread/SKILL.md', 'project', allow)); await fs.unlink(path.join(root, 'proofread/SKILL.md'));
  await fs.symlink(path.join(container, 'original/proofread/SKILL.md'), path.join(root, 'proofread/SKILL.md')); await assert.rejects(readDescriptor(root, 'proofread/SKILL.md', 'project', allow));
  await fs.unlink(path.join(root, 'proofread/SKILL.md')); await mkfifo(path.join(root, 'proofread/SKILL.md'), 0o400);
  await assert.rejects(readDescriptor(root, 'proofread/SKILL.md', 'project', allow));
});
