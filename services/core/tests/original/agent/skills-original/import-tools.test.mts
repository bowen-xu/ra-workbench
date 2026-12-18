/** Original skills/import/tests.rs four cases and skills/tools.rs full tool fixture. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {ToolCall} from '@research-assistant/agent-core/model';
import {RunError} from '@research-assistant/agent-core/runner';
import {SkillTools} from '../../../../src/agent/skills/tools.mts';
import {readDescriptor} from '../../../../src/agent/skills/files.mts';
import {scan, install, cancel, checkedChild, SkillImportError} from '../../../../src/agent/skills/import.mts';
import {unix, allow, canonicalDirectory, InstructionReadError} from './fixture.mts';
import {parse, object} from '../../platform/service-original-fixture.mts';
async function skill(root: string, name: string, body: string): Promise<void> {const directory = path.join(root, name); await fs.mkdir(path.join(directory, 'scripts'), {recursive: true}); await fs.writeFile(path.join(directory, 'SKILL.md'), `---\nname: ${name}\ndescription: Import test\n---\n${body}`); await fs.writeFile(path.join(directory, 'scripts/run.sh'), 'echo hello'); await fs.mkdir(path.join(directory, 'assets'), {recursive: true}); await fs.writeFile(path.join(directory, 'assets/sample.txt'), 'asset');}
const importFailure = (kind: 'Invalid' | 'Conflict') => (cause: unknown) => cause instanceof SkillImportError && cause.kind === kind;
test('multi_select_copies_complete_packages_and_requires_explicit_update', async t => {
  const source = await canonicalDirectory(t), app = await canonicalDirectory(t); await skill(source, 'one', 'old'); await skill(source, 'two', 'second');
  let preview = await scan(app, {kind: 'local', directory: source}); assert.equal(preview.candidates.length, 2); await install(app, preview.importId, preview.candidates.map(candidate => ({sourceId: candidate.sourceId, expectedExistingRevision: null})));
  assert.equal(await fs.readFile(path.join(app, '.agents/skills/one/assets/sample.txt'), 'utf8'), 'asset'); assert.equal((await fs.stat(path.join(app, '.agents/skills/two/scripts/run.sh'))).isFile(), true);
  await skill(source, 'one', 'updated'); preview = await scan(app, {kind: 'local', directory: source}); const one = preview.candidates.find(item => item.name === 'one'); assert.ok(one);
  await assert.rejects(install(app, preview.importId, [{sourceId: one.sourceId, expectedExistingRevision: null}]), importFailure('Conflict'));
  await install(app, preview.importId, [{sourceId: one.sourceId, expectedExistingRevision: one.existingRevision}]); assert.ok((await fs.readFile(path.join(app, '.agents/skills/one/SKILL.md'), 'utf8')).includes('updated'));
});
test('stale_revision_and_invalid_batch_leave_existing_package_intact', async t => {
  const source = await canonicalDirectory(t), app = await canonicalDirectory(t); await skill(source, 'one', 'initial'); let preview = await scan(app, {kind: 'local', directory: source});
  await install(app, preview.importId, [{sourceId: preview.candidates[0]!.sourceId, expectedExistingRevision: null}]); await skill(source, 'one', 'updated'); preview = await scan(app, {kind: 'local', directory: source});
  await fs.writeFile(path.join(app, '.agents/skills/one/SKILL.md'), '---\nname: one\ndescription: Changed\n---\nconcurrent edit');
  await assert.rejects(install(app, preview.importId, [{sourceId: preview.candidates[0]!.sourceId, expectedExistingRevision: preview.candidates[0]!.existingRevision}]), importFailure('Conflict'));
  assert.ok((await fs.readFile(path.join(app, '.agents/skills/one/SKILL.md'), 'utf8')).includes('concurrent edit')); await cancel(preview.importId);
});
test('rejects_linked_assets_and_linked_install_roots', unix, async t => {
  const source = await canonicalDirectory(t), app = await canonicalDirectory(t), outside = await canonicalDirectory(t); await skill(source, 'one', 'body'); await fs.symlink(outside, path.join(source, 'one/assets/link'));
  await assert.rejects(scan(app, {kind: 'local', directory: source}), importFailure('Invalid')); await fs.symlink(outside, path.join(app, '.agents/skills/link'));
  await assert.rejects(checkedChild(path.join(app, '.agents/skills'), 'link/subdirectory'));
});
test('git_source_rejects_credentials_non_https_and_invalid_refs_before_fetch', async t => {
  const app = await canonicalDirectory(t); for (const url of ['file:///tmp/example', 'https://user:password@example.com/repo', 'https://example.com/repo?token=private']) await assert.rejects(scan(app, {kind: 'git', url, ref: null, subdirectory: null}), importFailure('Invalid'));
  await assert.rejects(scan(app, {kind: 'git', url: 'https://example.com/repo', ref: '--invalid', subdirectory: null}), importFailure('Invalid'));
});
test('registered_tool_loads_and_reports_changed_or_revoked_sources', unix, async t => {
  const root = await canonicalDirectory(t); await fs.mkdir(path.join(root, 'review')); const source = path.join(root, 'review/SKILL.md'); await fs.writeFile(source, '---\ndescription: Review\n---\nOriginal');
  const descriptor = await readDescriptor(root, 'review/SKILL.md', 'project', allow); await fs.writeFile(path.join(root, 'review/reference.md'), 'Resource text');
  const disabled = new SkillTools([{descriptor: {...descriptor, allow_implicit_invocation: false}, root, explicit: false, authorize: () => assert.fail('disabled skill must not read files')}], 4096n);
  assert.deepEqual(disabled.definitions(), []); assert.equal(disabled.catalog(4096n).model_text, '[]'); await assert.rejects(disabled.validate({namespace: null, rawArgumentsJson: null, callId: 'disabled', name: 'research_load_skill', arguments: {identity: {...descriptor.identity}}}));
  const allowed = new Int32Array(new SharedArrayBuffer(4)); Atomics.store(allowed, 0, 1);
  const tools = new SkillTools([{descriptor: structuredClone(descriptor), root, explicit: false, authorize: () => {if (Atomics.load(allowed, 0) !== 1) throw new InstructionReadError('Unauthorized');}}], 4096n);
  const call: ToolCall = {namespace: null, rawArgumentsJson: null, callId: 'load', name: 'research_load_skill', arguments: {identity: {...descriptor.identity}}};
  assert.equal(tools.requiresResultReceipt(call), false); assert.equal(tools.definitions().length, 2); let output = await tools.authorizeAndExecute(structuredClone(call)); assert.equal(output.is_error, false);
  const loaded = object(parse(output.content)); assert.equal(object(loaded.skill!).name, descriptor.name); assert.ok(output.content.includes('Original')); assert.equal(tools.catalog(4096n).model_text.includes('Original'), false);
  const resourceCall: ToolCall = {namespace: null, rawArgumentsJson: null, callId: 'resource', name: 'research_read_skill_resource', arguments: {identity: {...descriptor.identity}, path: 'reference.md', expected_revision: null}};
  assert.equal(tools.requiresResultReceipt(resourceCall), false); assert.equal(tools.requiresResultReceipt({...call, name: 'unknown'}), true); const resource = await tools.authorizeAndExecute(structuredClone(resourceCall));
  assert.equal(resource.is_error, false); assert.ok(resource.content.includes('Resource text')); assert.ok(resource.content.includes('revision'));
  await assert.rejects(tools.validate({...resourceCall, arguments: {...object(resourceCall.arguments), path: '../outside.md'}})); await assert.rejects(tools.validate({...resourceCall, arguments: {identity: {...descriptor.identity}, path: 'reference.md', root: '/tmp'}}));
  await fs.writeFile(source, '---\ndescription: Review\n---\nChanged'); output = await tools.authorizeAndExecute(structuredClone(call)); assert.equal(output.is_error, true); assert.ok(output.content.includes('stale'));
  assert.ok((await tools.authorizeAndExecute(structuredClone(resourceCall))).content.includes('stale')); Atomics.store(allowed, 0, 0);
  assert.ok((await tools.authorizeAndExecute(resourceCall)).content.includes('unauthorized')); assert.ok((await tools.authorizeAndExecute(structuredClone(call))).content.includes('unauthorized'));
  await assert.rejects(
    tools.validate({...call, arguments: {identity: {...descriptor.identity, revision: descriptor.identity.revision.slice(0, -1)}}}),
    (cause: unknown) => cause instanceof RunError && cause.code === 'ToolArguments' && Boolean(cause.detail?.includes(descriptor.identity.revision)),
  );
  await assert.rejects(tools.validate({...call, arguments: {...object(call.arguments), explicit: true}})); await assert.rejects(tools.validate({...call, arguments: {identity: {environment_id: 'other', source_id: 'review/SKILL.md', revision: 'unknown'}}}));
});
