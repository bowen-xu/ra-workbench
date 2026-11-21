import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
/** Every original structured_generation/tests.rs permission/configuration case. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {paperGrants, seedExistingContext, requireWritableTarget} from '../../../../src/ai/structured-generation.mts';
import {promptResource} from '../../../../src/ai/structured-generation-support.mts';
import * as resources from '../../../../src/structured-resources/index.mts';
import * as configuration from '../../../../src/agent/context-session/configuration.mts';
import {database, writingSource, array, mutable, object, json} from './fixture.mts';

test('ordinary_conversation_configuration_recovery_has_no_internal_workflow_to_seed', async () => {
  const {db, conversation} = await database(); try {
    await seedExistingContext(null, null, db, conversation, writingSource()); assert.equal(await configuration.readIn(db, conversation), null);
  } finally {await db.close();}
});
test('portrait_generation_grants_its_own_template_and_persists_the_same_context_scope', async () => {
  const {db, conversation} = await database(); try {
    const portrait = await resources.findByPaper(db, 'paper', 'portrait'), template = await resources.ensurePaperTemplate(db, 'paper');
    await db.run('update structured_resources set template_id=?2,template_revision=1 where id=?1', [portrait.id, template.id]);
    const grants = await paperGrants(db, 'paper', [], conversation, 'portrait', 'frozen-source', writingSource());
    const anchors = grants.map(row => {assert.notEqual(row.anchor, null); assert.ok(row.anchor !== null); return object(decodeJsonValue(Buffer.from(row.anchor)));});
    const own = anchors.filter(anchor => object(anchor.resource).resourceId === template.id);
    assert.equal(own.length, 1, 'a readonly duplicate must not weaken the writable template target'); assert.equal(own[0]?.contextAccess, 'readWrite');
    assert.ok(anchors.every(anchor => anchor.sourceSnapshotId === 'frozen-source')); assert.ok(anchors.some(anchor => anchor.resourceKind === 'structuredReading'));
    const saved = await configuration.readIn(db, conversation); assert.ok(saved);
    const persistent = array(object(saved.state).persistent); assert.equal(persistent.length, 2);
    const parts = array(object(object(persistent[0]).resource).parts); assert.equal(parts.length, 3); assert.ok(parts.every(part => object(part).access === 'readWrite'));
    assert.equal(object(object(persistent[1]).resource).access, 'readOnly');
    await db.run('update agent_context_configurations set state_json=?2 where conversation_id=?1', [conversation, json({schemaVersion: 1n, persistent: [], temporary: []})]);
    await paperGrants(db, 'paper', [], conversation, 'portrait', null, writingSource());
    const empty = await configuration.readIn(db, conversation); assert.ok(empty); assert.deepEqual(object(empty.state).persistent, []);
  } finally {await db.close();}
});
test('reading_generation_pins_its_template_and_seeds_both_stage_targets', async () => {
  const {db, conversation} = await database(); try {
    const reading = await resources.findByPaper(db, 'paper', 'structuredReading'), template = await resources.ensurePaperTemplate(db, 'paper');
    await db.run('update structured_resources set template_id=?2,template_revision=1 where id=?1', [reading.id, template.id]);
    const grants = await paperGrants(db, 'paper', [], conversation, 'structuredReading', null, writingSource()); assert.equal(grants.length, 4);
    const target = grants.find(grant => grant.resourceId === reading.id); assert.ok(target?.anchor);
    assert.deepEqual(object(decodeJsonValue(Buffer.from(target.anchor))).frozenTemplateRef, {resourceId: template.id, revision: 1n});
    const saved = await configuration.readIn(db, conversation); assert.ok(saved); const persistent = array(object(saved.state).persistent); assert.equal(persistent.length, 2);
    const parts = array(object(object(persistent[0]).resource).parts);
    assert.ok(parts.some(part => object(part).selected === true && object(object(part).resource).resourceId === template.id && object(part).access === 'readWrite'));
    assert.ok(parts.some(part => object(object(part).resource).resourceId === reading.id && object(part).access === 'readWrite'));
  } finally {await db.close();}
});
test('repeated_generation_uses_saved_permissions_selections_and_additional_context', async () => {
  for (const kind of ['portrait', 'structuredReading']) {
    const {db, conversation} = await database(); try {
      await paperGrants(db, 'paper', [], conversation, kind, null, writingSource());
      const saved = await configuration.readIn(db, conversation); assert.ok(saved); const state = structuredClone(saved.state);
      const persistent = array(mutable(state).persistent), parts = array(mutable(mutable(persistent[0]).resource).parts);
      mutable(parts[0]).access = 'readOnly'; mutable(mutable(parts[0]).resource).access = 'readOnly';
      for (const part of parts.slice(1)) mutable(part).selected = false;
      persistent.length = 1; mutable(state).temporary = [{label: 'Additional metadata', resource: {kind: 'paperMetadata', resourceId: 'paper'}}];
      await db.run('update agent_context_configurations set state_json=?2 where conversation_id=?1', [conversation, json(state)]);
      const grants = await paperGrants(db, 'paper', [], conversation, kind, null, writingSource());
      const anchors = grants.map(grant => {assert.ok(grant.anchor); return object(decodeJsonValue(Buffer.from(grant.anchor)));});
      assert.equal(anchors.length, 2); assert.ok(anchors.every(anchor => anchor.contextAccess === 'readOnly'));
      assert.ok(anchors.some(anchor => object(anchor.resource).kind === 'paperMetadata'));
      const target = await resources.findByPaper(db, 'paper', kind); assert.throws(() => requireWritableTarget(grants, target.id));
      assert.deepEqual((await configuration.readIn(db, conversation))?.state, state);
      await db.run('update agent_context_configurations set state_json=?2 where conversation_id=?1', [conversation, json({schemaVersion: 1n, persistent: [], temporary: []})]);
      assert.deepEqual(await paperGrants(db, 'paper', [], conversation, kind, null, writingSource()), []);
    } finally {await db.close();}
  }
});
test('configured_whole_paper_groups_resolve_effective_members_without_promoting_permissions', async () => {
  const {db, conversation} = await database(); try {
    await paperGrants(db, 'paper', [], conversation, 'portrait', null, writingSource());
    const state = {schemaVersion: 1n, persistent: [{label: 'Paper', resource: {kind: 'paperGroup', resourceId: 'paper', parts: [], newMemberAccess: 'readWrite', groupAccess: 'readWrite'}}], temporary: []};
    await db.run('update agent_context_configurations set state_json=?2 where conversation_id=?1', [conversation, json(state)]);
    const target = await resources.findByPaper(db, 'paper', 'portrait');
    const grants = await paperGrants(db, 'paper', [], conversation, 'portrait', null, writingSource()); requireWritableTarget(grants, target.id);
    assert.ok(grants.every(grant => promptResource(grant) !== null)); assert.throws(() => requireWritableTarget(grants, 'another-paper-target'));
    const readonly = structuredClone(state); requireFixtureValue(readonly.persistent[0]).resource.groupAccess = 'readOnly';
    await db.run('update agent_context_configurations set state_json=?2 where conversation_id=?1', [conversation, json(readonly)]);
    const restricted = await paperGrants(db, 'paper', [], conversation, 'portrait', null, writingSource()); assert.throws(() => requireWritableTarget(restricted, target.id));
    assert.ok(restricted.every(grant => {assert.ok(grant.anchor); return object(decodeJsonValue(Buffer.from(grant.anchor))).contextAccess === 'readOnly';}));
  } finally {await db.close();}
});
