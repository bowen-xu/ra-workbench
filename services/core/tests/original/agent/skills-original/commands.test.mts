/** Full original skill catalog/document and instruction trust command tests. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {encodeJsonValue, decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {listFromRoot, setFromRoot, SkillCatalogResponseSerde, Error as CatalogError} from '../../../../src/agent/skill-catalog-commands.mts';
import {read as readSkillDocument, Error as DocumentError} from '../../../../src/agent/skill-document-commands.mts';
import {read as readTrust, update as updateTrust, root as trustRoot, ReadRequestSerde, UpdateRequestSerde, TrustResponseSerde, TrustCommandError} from '../../../../src/agent/instruction-trust-commands.mts';
import * as application from '../../../../src/agent/skills/application.mts';
import {AppStore} from '../../../../src/storage/app-store.mts';
import {openDatabase} from '../../notes/document-save-fixture.mts';
import {migrateThrough} from '../../notes/hbs-title-fixture.mts';
import {object} from '../../platform/service-original-fixture.mts';
import {canonicalDirectory, unix} from './fixture.mts';
async function skill(root: string, folder: string, text: string): Promise<string> {const directory = path.join(root, '.agents/skills', folder); await fs.mkdir(directory, {recursive: true}); const file = path.join(directory, 'SKILL.md'); await fs.writeFile(file, text); return file;}
test('lists_bounded_metadata_and_reports_malformed_skills_without_bodies', async t => {
  const root = await canonicalDirectory(t); await skill(root, 'review', '---\ndescription: Review prose\n---\nprivate body'); await skill(root, 'broken', 'invalid');
  const response = await listFromRoot(root); assert.equal(response.schemaVersion, 1); assert.equal(response.environmentId, 'application'); assert.equal(response.skills.length, 1);
  assert.equal(response.skills[0]!.name, 'review'); assert.equal(response.skills[0]!.enabled, true); assert.equal(response.skills[0]!.sourceId, '.agents/skills/review/SKILL.md');
  assert.equal(response.errors.length, 1); assert.equal(response.errors[0]!.sourceId, '.agents/skills/broken/SKILL.md'); assert.equal(response.errors[0]!.code, 'invalid_document');
  const json = Buffer.from(SkillCatalogResponseSerde.encode(response)).toString(); assert.equal(json.includes('private body'), false); assert.equal(json.includes(root), false);
});
test('missing_configuration_root_is_an_empty_catalog', async () => {
  const response = await listFromRoot('/definitely/missing/research-assistant-skill-root'); assert.deepEqual(response.skills, []); assert.deepEqual(response.errors, []);
});
test('set_requires_current_revision_and_changes_freezing_state', async t => {
  const root = await canonicalDirectory(t); await skill(root, 'review', '---\ndescription: Review prose\n---\nbody'); const listed = await listFromRoot(root), revision = listed.skills[0]!.revision;
  assert.equal((await application.freeze(root, '$review')).length, 1);
  await assert.rejects(setFromRoot(root, {sourceId: '.agents/skills/review/SKILL.md', revision: 'stale', enabled: false}), (cause: unknown) => cause instanceof CatalogError && cause.kind === 'InvalidCatalog');
  const disabled = await setFromRoot(root, {sourceId: '.agents/skills/review/SKILL.md', revision, enabled: false}); assert.equal(disabled.skills[0]!.revision, revision); assert.equal(disabled.skills[0]!.enabled, false); assert.deepEqual(await application.freeze(root, '$review'), []);
});
test('opens_only_the_exact_registered_application_version', async t => {
  const directory = await canonicalDirectory(t), db = await openDatabase(); t.after(async () => {if (db.open) await db.close();}); const store = await AppStore.forTest(db, path.join(directory, 'data/objects'));
  const root = store.agentConfigurationDirectory(), file = await skill(root, 'review', '---\nname: review\ndescription: Review prose\n---\nBound document'), identity = structuredClone((await application.discover(root)).skills[0]!.identity);
  assert.ok((await readSkillDocument(store, identity, null)).includes('Bound document'));
  const invalid = (cause: unknown) => cause instanceof DocumentError && cause.kind === 'InvalidSelection';
  await assert.rejects(readSkillDocument(store, {...identity, source_id: '../../unregistered/SKILL.md'}, null), invalid); await assert.rejects(readSkillDocument(store, {...identity, environment_id: 'manuscript:other'}, null), invalid);
  await fs.writeFile(file, '---\nname: review\ndescription: Review prose\n---\nNew version'); await assert.rejects(readSkillDocument(store, identity, null), invalid);
});
test('wire_rejects_paths_and_exposes_no_native_identity', () => {
  const id = randomUUID(); assert.throws(() => UpdateRequestSerde.decode(encodeJsonValue({manuscriptId: id, expectedRevision: 0n, granted: true, canonicalPath: '/outside'})));
  assert.throws(() => ReadRequestSerde.decode(encodeJsonValue({manuscriptId: 'invalid'})));
  const value = object(decodeJsonValue(TrustResponseSerde.encode({schemaVersion: 1, manuscriptId: id, revision: 1n, granted: true, rootMatches: true}))); assert.equal(Object.keys(value).length, 5); assert.equal(value.rootMatches, true);
});
test('native_settings_grant_checks_root_and_revocation_works_after_root_disappears', unix, async t => {
  const directory = await canonicalDirectory(t), db = await openDatabase(); t.after(async () => {if (db.open) await db.close();}); await migrateThrough(db, 78); const id = randomUUID();
  await db.run("insert into research_projects(id,title,summary,created_at) values ('project','fixture','','now')", []);
  await db.run("insert into manuscripts(id,project_id,title,root_path,created_at,updated_at) values (?1,'project','fixture','main.tex','now','now')", [id]);
  const store = await AppStore.forTest(db, path.join(directory, 'data/objects')); await fs.mkdir(path.join(store.workspaceResourceDirectory(), id, 'source'), {recursive: true});
  const before = await readTrust(store, id); assert.equal(before.revision, 0n); assert.equal(before.granted, false);
  const granted = await updateTrust(store, {manuscriptId: id, expectedRevision: 0n, granted: true}); assert.equal(granted.rootMatches, true); assert.equal((await readTrust(store, id)).rootMatches, true);
  const root = await trustRoot(store, id); await fs.rename(root, path.join(path.dirname(root), 'old-source')); const missing = await readTrust(store, id); assert.equal(missing.granted, true); assert.equal(missing.rootMatches, false);
  await assert.rejects(updateTrust(store, {manuscriptId: id, expectedRevision: 0n, granted: false}), (cause: unknown) => cause instanceof TrustCommandError && cause.kind === 'Conflict');
  const revoked = await updateTrust(store, {manuscriptId: id, expectedRevision: 1n, granted: false}); assert.equal(revoked.granted, false); assert.equal((await readTrust(store, id)).revision, 2n);
});
