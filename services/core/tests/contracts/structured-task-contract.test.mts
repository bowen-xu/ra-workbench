import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {decodeJsonValue, encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {isJsonObject} from '@research-assistant/agent-core/primitives';
import {validate as validateUserInput} from '@research-assistant/agent-core/user-input';
import type {SubmissionInput, ContextText} from '@research-assistant/agent-core/submission';
import {bindSkill} from '../../src/ai/structured-generation/prompt.mts';
import {paperGrants, requireWritableTarget} from '../../src/ai/structured-generation.mts';
import {AiError} from '../../src/ai/error.mts';
import {parseDocument} from '../../src/agent/skills.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {sources} from '../../src/app/core-sources.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import * as resources from '../../src/structured-resources/index.mts';
import {seedIn, readIn} from '../../src/agent/context-session/configuration.mts';

const skill = parseDocument('application', '.agents/skills/generate-paper-portrait/SKILL.md', 'generate-paper-portrait',
  Buffer.from('---\nname: generate-paper-portrait\ndescription: Synthetic binding fixture\n---\nUse the supplied task.\n')).descriptor;
function submission(text: string, userInput: SubmissionInput['userInput']): SubmissionInput {
  return {text, userInput, model: {providerId: 'fixture', modelId: 'synthetic', revision: null},
    remoteCompactionV2: null, reasoningEffort: null, serviceTier: null, context: [], instructions: [], instructionConfigs: [], skills: [], skillInstructions: []};
}

test('skill binding creates the original explicit reference from an empty composer input', () => {
  const input = Object.freeze(submission('配置 🧪', Object.freeze([])));
  const bound = bindSkill(input, skill);
  assert.equal(bound.text, '按照 @generate-paper-portrait 执行本次任务。\n\n配置 🧪');
  assert.deepEqual(bound.userInput, [{type: 'text', text: bound.text, textElements: [{startUtf16: 3n, endUtf16: 27n, itemIndex: 1n}]}, {type: 'skill', name: skill.name, identity: skill.identity}]);
  validateUserInput(bound.userInput, bound.text);
  assert.equal(input.text, '配置 🧪'); assert.deepEqual(input.userInput, []);
});

test('skill binding preserves existing composer identities and offsets in UTF-16 units', () => {
  const text = '🧪 @existing and extra', existing = {...skill.identity, source_id: '.agents/skills/existing/SKILL.md'};
  const input = Object.freeze(submission(text, Object.freeze([
    {type: 'text', text, textElements: Object.freeze([{startUtf16: 3n, endUtf16: 12n, itemIndex: 1n}])},
    {type: 'skill', name: 'existing', identity: existing},
  ])));
  const before = structuredClone(input), bound = bindSkill(input, skill), first = bound.userInput[0];
  assert.ok(first?.type === 'text');
  assert.deepEqual(first.textElements, [{startUtf16: 3n, endUtf16: 27n, itemIndex: 2n}, {startUtf16: 40n, endUtf16: 49n, itemIndex: 1n}]);
  assert.equal(bound.userInput[1], input.userInput[1]);
  validateUserInput(bound.userInput, bound.text);
  assert.deepEqual(input, before);
});

test('writable-target authorization uses the exact original resource identity and anchor', () => {
  const grant: ContextText = {sourceId: 'fixture', resourceId: 'target', revision: 'fixture', kind: 'paper', text: 'metadata', anchor: '{"contextAccess":"readWrite"}'};
  requireWritableTarget([Object.freeze(grant)], 'target');
  for (const value of [{...grant, resourceId: 'other'}, {...grant, anchor: '{"contextAccess":"readOnly"}'}, {...grant, anchor: null}, {...grant, anchor: 'invalid'}, {...grant, anchor: '[]'}]) {
    assert.throws(() => requireWritableTarget([value], 'target'), cause => cause instanceof AiError && cause.kind === 'InvalidInput');
  }
});

test('legacy immutable workflows without the structured-resource migration keep empty grants', async () => {
  const sql = await sqlite3.open(':memory:');
  try {assert.deepEqual(await paperGrants(sql, 'fixture', [], randomUUID(), 'portrait', null, null), []);}
  finally {await sql.close();}
});

async function fixture(t: TestContext) {
  const directory = await mkdtemp(fileURLToPath(new URL('../../../../.tmp/structured-task-', import.meta.url)));
  const runtime = await openNoteProjectionRuntime();
  const store = await AppStore.openWithPaths({dataDirectory: path.join(directory, 'data'), agentConfigurationDirectory: path.join(directory, 'configuration')},
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: runtime}));
  t.after(async () => {try {await store.sharedAgentConnection().close();} finally {runtime.close(); await rm(directory, {recursive: true, force: true});}});
  const paper = randomUUID(), conversation = randomUUID();
  await store.query(async sql => {
    await sql.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values(?1,'journalArticle','Synthetic paper','now','now')", paper);
    await sql.run("insert into agent_conversations(id,title) values(?1,'Synthetic task')", conversation);
    await resources.ensurePaperResources(sql, paper);
  });
  return {store, paper, conversation};
}

test('paper task grants keep target priority, snapshot and exact frozen template revision', async t => {
  const {store, paper, conversation} = await fixture(t), revision = 9007199254740993n;
  const target = await store.query(sql => resources.findByPaper(sql, paper, 'structuredReading'));
  // Seed a synthetic pinned version; this case exercises grant admission, not template creation.
  const template = {id: randomUUID()};
  await store.query(async sql => {
    await sql.run("insert into structured_resources(id,kind,title,revision) values(?1,'readingTemplate','Synthetic pinned template',?2)", template.id, revision);
    await sql.run("insert into structured_resource_revisions(resource_id,revision,content_json,baseline_json,reviewed_fields_json,protected_fields_json,editor_kind) values(?1,?2,null,null,'[]','[]','human')", template.id, revision);
    await sql.run('update structured_resources set template_id=?1,template_revision=?2 where id=?3', template.id, revision, target.id);
  });
  const grants = await store.query(sql => paperGrants(sql, paper, [], conversation, 'structuredReading', 'snapshot-fixture', null));
  assert.equal(grants[0]?.resourceId, target.id); requireWritableTarget(grants, target.id);
  for (const grant of grants) {
    const anchor = decodeJsonValue(Buffer.from(grant.anchor ?? 'null')); assert.ok(isJsonObject(anchor));
    assert.equal(anchor.sourceSnapshotId, 'snapshot-fixture');
    if (grant.resourceId === target.id) assert.deepEqual(anchor.frozenTemplateRef, {resourceId: template.id, revision});
    else assert.equal(anchor.frozenTemplateRef, undefined);
  }
  assert.ok(grants.some(grant => grant.resourceId === template.id));
  const saved = await store.query(sql => readIn(sql, conversation)); assert.ok(saved);
  const original = Buffer.from(encodeCanonicalJsonValue(saved.state));
  await store.query(sql => paperGrants(sql, paper, [], conversation, 'structuredReading', 'snapshot-fixture', null));
  const reopened = await store.query(sql => readIn(sql, conversation)); assert.ok(reopened);
  assert.deepEqual(Buffer.from(encodeCanonicalJsonValue(reopened.state)), original);
});

test('existing user context remains authoritative when the task target is read-only', async t => {
  const {store, paper, conversation} = await fixture(t);
  const target = await store.query(sql => resources.findByPaper(sql, paper, 'portrait'));
  await store.query(sql => seedIn(sql, conversation, [{kind: 'structuredObject', resourceId: target.id, access: 'readOnly'}], null));
  const before = await store.query(sql => readIn(sql, conversation));
  const grants = await store.query(sql => paperGrants(sql, paper, [], conversation, 'portrait', null, null));
  assert.equal(grants.length, 1); assert.equal(grants[0]?.resourceId, target.id);
  assert.throws(() => requireWritableTarget(grants, target.id), cause => cause instanceof AiError && cause.kind === 'InvalidInput');
  assert.deepEqual(await store.query(sql => readIn(sql, conversation)), before);
});
