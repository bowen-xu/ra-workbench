/** Complete original skills/application.rs and skills/bundled/tests.rs cases. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import type {SubmissionInput} from '@research-assistant/agent-core/submission';
import {SubmissionError} from '@research-assistant/agent-core/submission';
import {OwnedToolRegistration} from '@research-assistant/agent-core/tool-registry';
import * as application from '../../../../src/agent/skills/application.mts';
import {freezeApplication} from '../../../../src/agent/skills/injection.mts';
import {installDefaults} from '../../../../src/agent/skills/bundled.mts';
import {EDIT_NOTES} from '../../../../src/agent/skills/bundled-resources.mts';
import {loadSelected} from '../../../../src/agent/skills/files.mts';
import {loadResource} from '../../../../src/agent/skills/resources.mts';
import {setEnabled} from '../../../../src/agent/config/skills.mts';
import {RejectingToolExecutor} from '../../../../src/agent/composed-tools.mts';
import {insertIn} from '../../../../src/agent/repository/submissions.mts';
import {AppStore} from '../../../../src/storage/app-store.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {openDatabase} from '../../notes/document-save-fixture.mts';
import {canonicalDirectory, allow, unix} from './fixture.mts';
function input(): SubmissionInput {return {remoteCompactionV2: null, text: 'review', userInput: [], skillInstructions: [], model: {providerId: 'test', modelId: 'test', revision: null}, reasoningEffort: null, serviceTier: null, context: [], instructions: [], instructionConfigs: [], skills: []};}
async function writeApplication(root: string, folder: string, text: string): Promise<string> {const destination = path.join(root, '.agents/skills', folder); await fs.mkdir(destination, {recursive: true}); await fs.writeFile(path.join(destination, 'SKILL.md'), text); return destination;}
const review = '---\ndescription: Review prose\n---\nReview body';
const disabled = "schema_version=1\n[[skills.config]]\nsource_id='.agents/skills/review/SKILL.md'\nenabled=false";

test('general_host_loads_frozen_skill_and_reference_only_on_demand_after_restore', async t => {
  const directory = await canonicalDirectory(t), db = await openDatabase(); t.after(async () => {if (db.open) await db.close();}); await migrate(db); const conversation = randomUUID();
  await db.run("insert into agent_conversations(id,title) values(?1,'General skill fixture')", [conversation]); const store = await AppStore.forTest(db, path.join(directory, 'objects'));
  const packageRoot = await writeApplication(store.agentConfigurationDirectory(), 'editing', '---\ndescription: Edit structured objects\n---\nRead schema.md before editing.');
  await fs.writeFile(path.join(packageRoot, 'schema.md'), 'Synthetic detailed schema, loaded only when requested.');
  const [skills, prompts] = await freezeApplication(store.agentConfigurationDirectory(), 'Discuss', []); assert.deepEqual(prompts, []); assert.equal(skills[0]!.explicit, false); const identity = structuredClone(skills[0]!.descriptor.identity);
  const guard = await store.connection(); let record;
  try {await guard.raw.exec('BEGIN DEFERRED'); record = await insertIn(guard.raw, conversation, randomUUID(), {...input(), text: 'Discuss', model: {providerId: 'fixture', modelId: 'fixture', revision: null}, skills, skillInstructions: prompts}); await guard.raw.exec('COMMIT');} finally {await guard.close();}
  for (let index = 0; index < 2; index++) {
    const registered = await application.registration(store.clone(), structuredClone(record), new OwnedToolRegistration([], new RejectingToolExecutor())), [definitions, executor] = registered.intoParts();
    assert.equal(definitions.filter(definition => definition.name === 'research_load_skill').length, 1);
    assert.ok(definitions.every(definition => !definition.description.includes('Synthetic detailed schema') && !JSON.stringify(definition.parameters).includes('Synthetic detailed schema')));
    const loaded = await executor.authorizeAndExecute({namespace: null, rawArgumentsJson: null, callId: 'load', name: 'research_load_skill', arguments: {identity: {...identity}}});
    assert.equal(loaded.is_error, false); assert.ok(loaded.content.includes('Read schema.md'));
    const reference = await executor.authorizeAndExecute({namespace: null, rawArgumentsJson: null, callId: 'schema', name: 'research_read_skill_resource', arguments: {identity: {...identity}, path: 'schema.md', expected_revision: null}});
    assert.equal(reference.is_error, false); assert.ok(reference.content.includes('Synthetic detailed schema'));
  }
});
test('freezes_only_explicit_skills_from_the_application_root', async t => {
  const root = await canonicalDirectory(t); await writeApplication(root, 'review', review); const selected = await application.freeze(root, '$review');
  assert.equal(selected.length, 1); assert.equal(selected[0]!.explicit, true); assert.equal(selected[0]!.descriptor.identity.environment_id, 'application');
});
test('rejects_persisted_skill_identities_outside_the_application_root', () => {
  const value = {...input(), skills: [{descriptor: {identity: {environment_id: 'workspace:other', source_id: '.agents/skills/review/SKILL.md', revision: 'revision'}, name: 'review', description: 'Review', allow_implicit_invocation: true}, explicit: true}]};
  assert.throws(() => application.validate(value), (cause: unknown) => cause instanceof SubmissionError && cause.code === 'Corrupt');
});
test('disabled_application_skill_is_not_frozen_even_when_explicitly_named', async t => {
  const root = await canonicalDirectory(t); await writeApplication(root, 'review', review); await fs.mkdir(path.join(root, 'agent')); await fs.mkdir(path.join(root, 'agent'), {recursive: true}); await fs.writeFile(path.join(root, 'agent/config.toml'), disabled);
  assert.deepEqual(await application.freeze(root, '$review'), []);
});
test('structured_source_selection_ignores_unknown_and_disabled_sources', async t => {
  const root = await canonicalDirectory(t); await writeApplication(root, 'review', review); await fs.mkdir(path.join(root, 'agent'), {recursive: true}); await fs.writeFile(path.join(root, 'agent/config.toml'), disabled);
  assert.deepEqual(await application.freezeSources(root, ['.agents/skills/review/SKILL.md', '.agents/skills/missing/SKILL.md']), []);
});
test('embedded_package_is_discovered_selected_and_resources_are_read_by_existing_ports', async t => {
  const directory = await canonicalDirectory(t), root = path.join(directory, 'application-config'); await installDefaults(root); const catalog = await application.discover(root);
  assert.deepEqual(catalog.rejected, []); assert.equal(catalog.skills.length, 1); const descriptor = catalog.skills[0]!; assert.equal(descriptor.name, 'edit-notes'); assert.equal(descriptor.identity.environment_id, 'application'); assert.equal(descriptor.identity.source_id, '.agents/skills/edit-notes/SKILL.md');
  const selected = await application.freeze(root, '$edit-notes'); assert.equal(selected.filter(skill => skill.explicit).length, 1); assert.equal(selected[0]!.explicit, true); const canonical = await fs.realpath(root);
  assert.ok((await loadSelected(canonical, descriptor, true, 1_048_576n, allow)).body.includes('research_apply_patch'));
  const resource = await loadResource(canonical, descriptor, true, {identity: structuredClone(descriptor.identity), path: 'references/text-view.md', expected_revision: null}, 1_048_576n, allow); assert.equal(resource.text, EDIT_NOTES.protocol);
  await installDefaults(canonical); assert.deepEqual((await application.discover(canonical)).skills[0]!.identity, descriptor.identity);
});
test('existing_package_is_never_overwritten_and_disabled_policy_is_preserved', async t => {
  const root = await canonicalDirectory(t), userSkill = '---\nname: edit-notes\ndescription: My customized skill\n---\nMy instructions\n', packageRoot = await writeApplication(root, 'edit-notes', userSkill);
  await setEnabled(root, '.agents/skills/edit-notes/SKILL.md', false); await installDefaults(root); assert.equal(await fs.readFile(path.join(packageRoot, 'SKILL.md'), 'utf8'), userSkill);
  await assert.rejects(fs.stat(path.join(packageRoot, 'references')), {code: 'ENOENT'}); assert.equal((await application.freeze(root, '$edit-notes')).some(skill => skill.explicit), false);
});
test('removal_is_not_reversed_on_restart', async t => {
  const root = await canonicalDirectory(t); await installDefaults(root); await fs.rm(path.join(root, '.agents/skills/edit-notes'), {recursive: true}); await installDefaults(root);
  assert.equal((await application.discover(root)).skills.some(skill => skill.name === 'edit-notes'), false);
});
test('existing_same_name_at_another_source_does_not_become_ambiguous', async t => {
  const root = await canonicalDirectory(t); await writeApplication(root, 'custom-notes', '---\nname: edit-notes\ndescription: Customized notes\n---\nCustom\n'); await installDefaults(root); await assert.rejects(fs.stat(path.join(root, '.agents/skills/edit-notes')), {code: 'ENOENT'});
  const selected = await application.freeze(root, '$edit-notes'), explicit = selected.filter(skill => skill.explicit); assert.equal(explicit.length, 1); assert.equal(selected.filter(skill => skill.descriptor.name === 'edit-notes').length, 1); assert.equal(explicit[0]!.descriptor.identity.source_id, '.agents/skills/custom-notes/SKILL.md');
});
test('linked_installation_boundary_is_rejected_without_touching_the_destination', unix, async t => {
  const root = await canonicalDirectory(t), outside = await canonicalDirectory(t); await fs.mkdir(path.join(root, '.agents')); await fs.symlink(outside, path.join(root, '.agents/skills'));
  await assert.rejects(installDefaults(root)); assert.equal((await fs.readdir(outside)).length, 0);
});
test('plugin_skill_package_has_independent_removal_receipt_and_versioned_references', async t => {
  const root = await canonicalDirectory(t);
  const pluginDocs = [
    {id: 'skill-sample-extra', assetPath: 'skills/sample-extra/SKILL.md', name: 'Sample Extra Skill', workflow: 'sample',
      skillPath: '.agents/skills/sample-extra/SKILL.md', embedded: '---\nname: sample-extra\ndescription: Extra plugin skill\n---\nRead guide.\n'},
    {id: 'skill-sample-extra-guide', assetPath: 'skills/sample-extra/references/guide.md', name: 'Sample Guide', workflow: 'sample',
      skillPath: '.agents/skills/sample-extra/references/guide.md', embedded: 'Sample guide text.\n'},
  ];
  await installDefaults(root, pluginDocs); const descriptor = (await application.discover(root)).skills.find(skill => skill.name === 'sample-extra'); assert.ok(descriptor); const canonical = await fs.realpath(root);
  assert.equal((await loadResource(canonical, descriptor, true, {identity: structuredClone(descriptor.identity), path: 'references/guide.md', expected_revision: null}, 1_048_576n, allow)).text, 'Sample guide text.\n');
  await fs.rm(path.join(root, '.agents/skills/sample-extra'), {recursive: true}); await installDefaults(root, pluginDocs); assert.equal((await application.discover(root)).skills.some(skill => skill.name === 'sample-extra'), false); assert.equal((await fs.stat(path.join(root, '.agents/skills/edit-notes'))).isDirectory(), true);
});
test('plugin_skill_package_upgrades_unmodified_files_across_versions_while_preserving_user_edits', async t => {
  const root = await canonicalDirectory(t);
  const v1Docs = [
    {id: 'skill-sample-up', assetPath: 'skills/sample-up/SKILL.md', name: 'Sample Up Skill', workflow: 'sample',
      skillPath: '.agents/skills/sample-up/SKILL.md', embedded: '---\nname: sample-up\ndescription: Version 1 skill\n---\nVersion 1 body.\n'},
    {id: 'skill-sample-up-guide', assetPath: 'skills/sample-up/references/guide.md', name: 'Sample Guide', workflow: 'sample',
      skillPath: '.agents/skills/sample-up/references/guide.md', embedded: 'Guide v1.\n'},
  ];
  await installDefaults(root, v1Docs);
  // Simulate legacy initialized-v1 receipt upgrading to v2 plugin release
  await fs.writeFile(path.join(root, '.agents/skills/.bundled-sample-up.initialized'), 'initialized-v1\n', 'utf8');
  const v2Docs = [
    {...v1Docs[0]!, embedded: '---\nname: sample-up\ndescription: Version 2 skill\n---\nVersion 2 multi-subagent body.\n'},
    {...v1Docs[1]!, embedded: 'Guide v2.\n'},
  ];
  await installDefaults(root, v2Docs);
  assert.match(await fs.readFile(path.join(root, '.agents/skills/sample-up/SKILL.md'), 'utf8'), /Version 2 multi-subagent body/);
  assert.equal(await fs.readFile(path.join(root, '.agents/skills/sample-up/references/guide.md'), 'utf8'), 'Guide v2.\n');

  // If user customizes SKILL.md on disk, a subsequent v3 upgrade must preserve user's custom file
  const userEdit = '---\nname: sample-up\ndescription: User custom skill\n---\nUser custom body.\n';
  await fs.writeFile(path.join(root, '.agents/skills/sample-up/SKILL.md'), userEdit, 'utf8');
  const v3Docs = [
    {...v1Docs[0]!, embedded: '---\nname: sample-up\ndescription: Version 3 skill\n---\nVersion 3 body.\n'},
    {...v1Docs[1]!, embedded: 'Guide v3.\n'},
  ];
  await installDefaults(root, v3Docs);
  assert.equal(await fs.readFile(path.join(root, '.agents/skills/sample-up/SKILL.md'), 'utf8'), userEdit);
});
