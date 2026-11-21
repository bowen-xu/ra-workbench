import {array} from '../model-contracts-original/fixture.mts';
import {record} from '../model-contracts-original/fixture.mts';
import {must} from '../model-contracts-original/fixture.mts';
/** Complete original configuration_tests.rs fixture/selected and all four cases. */
import test from 'node:test';
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {seedIn, readIn, importLegacyIn, check} from '../../../../src/agent/context-session/configuration.mts';
import {database, id, scalar, writingSource, kind} from './fixture.mts';
import {SQL} from './catalog-configuration-original-resources.mts';
async function fixture(t: TestContext, archived: boolean) {const db = await database(t), conversation = id(); await db.run(SQL['configuration_tests.rs'][0]!, [conversation, archived]); for (const paper of ['paper', 'other']) await db.run(SQL['configuration_tests.rs'][1]!, [paper]); return [db, conversation] as const;}
function selected(): JsonValue {return {schemaVersion: 1n, persistent: [{resource: {kind: 'paperMetadata', resourceId: 'paper'}, label: 'Persisted metadata'}], temporary: [{resource: {kind: 'paperMetadata', resourceId: 'other'}, label: 'One turn metadata'}]};}
test('native_explicit_empty_wins_over_legacy_choices_without_validation', async t => {
  const [db, conversation] = await fixture(t, false); await seedIn(db, conversation, [], writingSource()); const original = await readIn(db, conversation); assert.ok(original); await importLegacyIn(db, conversation, selected(), writingSource()); await importLegacyIn(db, conversation, {invalid: 'old cache'}, writingSource()); const saved = await readIn(db, conversation); assert.ok(saved); assert.equal(saved.revision, original.revision); assert.deepEqual(saved.state, original.state);
});
test('archived_configuration_recovers_temporary_selections_without_write_authority', async t => {
  const [db, conversation] = await fixture(t, true), state = selected(); await importLegacyIn(db, conversation, state, writingSource()); const saved = await readIn(db, conversation); assert.ok(saved); assert.equal(saved.revision, 1n); assert.deepEqual(saved.state, state); assert.equal(array(record(must(saved.state)).persistent).length, 1); assert.equal(array(record(must(saved.state)).temporary).length, 1); await assert.rejects(check(db, conversation, true), kind('ConversationUnavailable')); await assert.rejects(seedIn(db, conversation, [], writingSource()), kind('ConversationUnavailable'));
});
test('deleted_conversations_are_skipped_without_creating_configuration', async t => {
  const [db, conversation] = await fixture(t, false); await db.run(SQL['configuration_tests.rs'][2]!, [conversation]); await importLegacyIn(db, conversation, selected(), writingSource()); assert.equal(await scalar(db, SQL['configuration_tests.rs'][3]!), 0n);
});
test('invalid_foreign_scope_is_reported_and_same_client_selection_can_be_repaired', async t => {
  const [db, conversation] = await fixture(t, false), state = {schemaVersion: 1n, persistent: [{resource: {kind: 'paperGroup', resourceId: 'paper', parts: [{resource: {kind: 'paperMetadata', resourceId: 'other'}, label: 'Foreign metadata', selected: true, access: 'readOnly'}]}, label: 'Paper'}], temporary: []};
  await assert.rejects(importLegacyIn(db, conversation, state, writingSource()), kind('InvalidInput')); assert.equal(await readIn(db, conversation), null); assert.equal(state.persistent[0]!.resource.parts[0]!.resource.resourceId, 'other'); const repaired = state; repaired.persistent[0]!.resource.parts[0]!.resource.resourceId = 'paper'; await importLegacyIn(db, conversation, repaired, writingSource()); assert.deepEqual((await readIn(db, conversation))!.state, repaired);
});
