/** Original system_documents behavior verified with neutral synthetic plugin definitions. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {setImmediate as yieldNow} from 'node:timers/promises';
import {read, write, prompt, skillOverride, registerDefinitionsForRoot, type Definition} from '../../../src/system-documents/index.mts';
import * as storage from '../../../src/system-documents/storage.mts';
import * as registry from '../../../src/system-documents/registry.mts';
import {Approvals} from '../../../src/system-documents/approvals.mts';
import {AgentCancellation} from '../../../src/agent/cancellation.mts';
import * as application from '../../../src/agent/skills/application.mts';
import * as bundled from '../../../src/agent/skills/bundled.mts';
import * as files from '../../../src/agent/skills/files.mts';
import * as resources from '../../../src/agent/skills/resources.mts';
import {temporaryDirectory, object, array, parse, rejection} from './service-original-fixture.mts';

const DEFINITIONS: readonly Definition[] = [
  {id: 'sample-task', assetPath: 'prompts/sample-task.md', name: '示例任务提示词.md', workflow: 'shared', skillPath: null, embedded: '{{ task }}\n\n{{ contract }}\n\n{{ preferences }}\n', requiredTemplateVars: ['task', 'contract', 'preferences']},
  {id: 'sample-contract', assetPath: 'prompts/sample-contract.md', name: '示例格式.md', workflow: 'shared', skillPath: null, embedded: '```\n{{ schema }}\n```\n', requiredTemplateVars: ['schema']},
  {id: 'sample-skill', assetPath: 'skills/sample-skill/SKILL.md', name: '示例技能 · SKILL.md', workflow: 'shared', skillPath: '.agents/skills/sample-skill/SKILL.md', embedded: '---\nname: sample-skill\ndescription: Sample bundled skill.\n---\n\nBody text.\n', validateSkillName: true},
  {id: 'sample-reference', assetPath: 'skills/sample-skill/references/guide.md', name: '示例参考 · guide.md', workflow: 'shared', skillPath: '.agents/skills/sample-skill/references/guide.md', embedded: '# Guide\n\nReference content.\n'},
];

async function setupRoot(t: test.TestContext): Promise<string> {
  const root = await fs.realpath(await temporaryDirectory(t));
  registerDefinitionsForRoot(root, DEFINITIONS);
  t.after(() => registerDefinitionsForRoot(root, []));
  return root;
}

test('active_content_and_review_baseline_survive_reopen', async t => {
  const root = await setupRoot(t), before = await read(root, 'sample-task'), text = `${before.content}\n用户新增说明。\n`;
  const changed = await write(root, before.id, before.revision, text, before.baseline);
  assert.equal(await prompt(root, before.id), text); assert.notEqual(changed.content, changed.baseline);
  await assert.rejects(write(root, before.id, before.revision, text, before.baseline));
  const reopened = await read(root, before.id); assert.equal(reopened.revision, changed.revision);
  const kept = await write(root, before.id, reopened.revision, text, text); assert.equal(kept.content, kept.baseline);
  const second = `${text}\n另一处修改。\n`, again = await write(root, before.id, kept.revision, second, kept.baseline);
  const undone = await write(root, before.id, again.revision, again.baseline, again.baseline); assert.equal(undone.content, text);
  // Disabling the plugin preserves saved overrides; re-enabling restores them.
  registerDefinitionsForRoot(root, []);
  assert.deepEqual(await storage.list(root), []);
  registerDefinitionsForRoot(root, DEFINITIONS);
  assert.equal((await read(root, before.id)).content, text);
});
test('closed_catalog_and_template_variables_are_validated', async t => {
  const root = await setupRoot(t);
  for (const doc of await storage.list(root)) registry.validate(doc.id, doc.content, DEFINITIONS);
  for (const source of ['source://system/../../secret', 'source://system/unknown']) assert.throws(() => registry.idFromPath(source, DEFINITIONS));
  await assert.rejects(read(root, '../anything'));
  assert.throws(() => registry.validate('sample-task', 'missing variables', DEFINITIONS));
  assert.throws(() => registry.validate('sample-contract', '{{unknown}}', DEFINITIONS));
  assert.throws(() => registry.validate('sample-skill', '---\nname: replacement\ndescription: x\n---\nbody', DEFINITIONS));
});
test('agent_paths_match_exact_registered_objects_without_old_or_custom_aliases', async () => {
  for (const document of DEFINITIONS) {const source = registry.path(document.id, DEFINITIONS); assert.ok(source.startsWith('source://agents/')); assert.equal(registry.idFromPath(source, DEFINITIONS), document.id);}
  assert.equal(registry.idFromPath('source://agents/prompts/./%73ample-task.md', DEFINITIONS), 'sample-task');
  assert.throws(() => registry.idFromPath('source://agents/prompts%2Fsample-task.md', DEFINITIONS));
  let fixtureBytes: string;
  try {fixtureBytes = await fs.readFile(new URL('../../../../../tests/fixtures/source-addresses.json', import.meta.url), 'utf8');}
  catch (cause) {
    if (!(cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT')) throw cause;
    fixtureBytes = await fs.readFile(path.resolve(process.cwd(), 'tests/fixtures/source-addresses.json'), 'utf8');
  }
  const fixture = object(parse(fixtureBytes));
  for (const source of array(fixture.unregistered!)) {assert.equal(typeof source, 'string'); assert.throws(() => registry.idFromPath(source as string, DEFINITIONS), String(source));}
});
test('skill_override_and_durable_write_receipt_use_exact_document', async t => {
  const root = await setupRoot(t), before = await read(root, 'sample-skill'), content = `${before.content}\n新规则。\n`;
  const saved = await storage.commit(root, before.id, before.revision, content, before.baseline, 'request-1');
  assert.equal((await storage.receipt(root, 'request-1'))?.revision, saved.revision); assert.equal(await storage.receipt(root, 'unknown'), null);
  assert.equal(await skillOverride(root, '.agents/skills/sample-skill/SKILL.md'), content);
  assert.equal(await skillOverride(root, '../sample-skill/SKILL.md'), null);
  await assert.rejects(storage.commit(root, 'sample-task', 'bad', 'bad', 'bad', 'request-1'));
});
test('approval_is_exact_denial_and_cancel_do_not_grant', async t => {
  const root = await setupRoot(t), doc = await read(root, 'sample-task'), approvals = new Approvals(), conversation = randomUUID();
  const ask = approvals.ask(conversation, structuredClone(doc), 'new text', new AgentCancellation()); await yieldNow();
  const pending = approvals.pending(conversation); assert.equal(pending.length, 1); const id = pending[0]!.id;
  assert.match(id, /^[0-9a-f-]{36}$/); assert.throws(() => approvals.decide(randomUUID(), id, true)); approvals.decide(conversation, id, false);
  const cause = await rejection(() => ask); assert.ok(cause instanceof Error); const reason = object(parse(cause.message));
  assert.equal(reason.code, 'edit_declined'); assert.equal(reason.operationId, id); assert.throws(() => approvals.decide(conversation, id, true));
  assert.equal((await read(root, doc.id)).revision, doc.revision);
  const cancellation = new AgentCancellation(), other = approvals.ask(conversation, doc, 'other text', cancellation); await yieldNow();
  assert.equal(approvals.pending(conversation).length, 1); await cancellation.cancel(); await rejection(() => other); assert.deepEqual(approvals.pending(conversation), []);
});
test('symlink_storage_and_lock_are_rejected', {skip: process.platform === 'win32'}, async t => {
  const root = await setupRoot(t), outside = path.join(await temporaryDirectory(t), 'outside'); await fs.writeFile(outside, '');
  const doc = await read(root, 'sample-task'), state = path.join(root, 'builtin-documents.v1.json'); await fs.symlink(outside, state);
  await assert.rejects(read(root, doc.id)); await fs.unlink(state); await fs.symlink(outside, path.join(root, '.builtin-documents.lock'));
  await assert.rejects(write(root, doc.id, doc.revision, doc.content, doc.baseline));
});
test('application_skill_discovery_and_resource_reads_use_active_overrides', async t => {
  const root = await setupRoot(t); await bundled.installDefaults(root, DEFINITIONS);
  const original = (await application.discover(root)).skills.find(skill => skill.name === 'sample-skill'); assert.ok(original);
  const before = await read(root, 'sample-skill'), content = `${before.content}\nRuntime custom rule.\n`;
  await write(root, before.id, before.revision, content, before.baseline);
  const current = (await application.discover(root)).skills.find(skill => skill.name === original.name); assert.ok(current);
  assert.notEqual(current.identity.revision, original.identity.revision);
  await assert.rejects(files.loadSelected(root, original, true, 131072n, () => {}));
  const loaded = await files.loadSelected(root, current, true, 131072n, () => {}); assert.ok(loaded.body.includes('Runtime custom rule.'));
  const reference = await read(root, 'sample-reference'), text = `${reference.content}\nRuntime reference rule.\n`;
  await write(root, reference.id, reference.revision, text, reference.baseline);
  const request = {identity: structuredClone(current.identity), path: 'references/guide.md', expected_revision: null};
  assert.equal((await resources.loadResource(root, current, true, request, 131072n, () => {})).text, text);
});
