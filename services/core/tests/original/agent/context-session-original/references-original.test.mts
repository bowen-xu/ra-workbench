import {decodeFixtureJson} from './fixture.mts';
import {record} from '../model-contracts-original/fixture.mts';
import {borrowMutable} from '../model-contracts-original/fixture.mts';
import {must} from '../model-contracts-original/fixture.mts';
/** All five original references/tests.rs cases; original source and mention codecs remain unique. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {ContextTextSerde, type ContextText} from '@research-assistant/agent-core/submission';
import {UserInputSerde} from '@research-assistant/agent-core/user-input';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import * as grants from '../../../../src/agent/context-session/resource-grants.mts';
import {validateMentions} from '../../../../src/agent/skills/injection.mts';
import {withDb} from './fixture.mts';
import {fixture, mention, group, resolve} from './references-original-fixture.mts';
const contexts = defineSerde<readonly ContextText[]>({kind: 'array', item: {kind: 'ref', resolve: () => ContextTextSerde.shape}});
test('grouped_note_reference_resolves_and_validates_without_a_duplicate_grant_or_body_snapshot', async t => {
  const {store, page} = await fixture(t); await withDb(store, async db => {
    for (const dynamic of [false, true]) for (const ceiling of ['readOnly', 'readWrite'] as const) {
      const resources = [group(ceiling, [], dynamic), {kind: 'note' as const, resourceId: page}], context = await grants.grants(db, resources, null); assert.equal(context.length, 1); const original = structuredClone(context), input = mention(page); await resolve(db, store, input, context); assert.deepEqual(context, original); const member = await grants.noteReference(db, context, page); assert.ok(member); const item = input[0]; assert.ok(item?.type === 'mention' && item.target.kind === 'file' && item.target.sourceId === member.sourceId && item.target.resourceId === page); assert.ok(member.anchor !== null); const anchor = decodeFixtureJson(member.anchor); assert.equal(record(must(anchor)).contextAccess, ceiling); assert.equal(record(must(anchor)).content, 'resourceGrant'); await validateMentions(store, db, input, context); const restored = contexts.decode(contexts.encode(context)); await validateMentions(store, db, input, restored);
    }
  });
});
test('excluded_or_foreign_notes_cannot_resolve_through_group_authority', async t => {
  const {store, page, foreign} = await fixture(t); await withDb(store, async db => {for (const target of [page, foreign]) {const context = await grants.grants(db, [group('readWrite', [page], true)], null), input = mention(target), original = structuredClone(input); await resolve(db, store, input, context); assert.deepEqual(input, original);}});
});
test('unresolved_tags_do_not_block_submission_or_create_grants', async t => {
  const {store, page, foreign} = await fixture(t); await withDb(store, async db => {
    const context = await grants.grants(db, [group('readWrite', [], true)], null), input = mention(page); await resolve(db, store, input, context);
    for (const field of ['sourceId', 'resourceId', 'revision']) {const forged = decodeFixtureJson(UserInputSerde.encode(input[0]!)); record(record(forged).target)[field] = field === 'resourceId' ? foreign : 'forged'; const candidate = [UserInputSerde.decode(encodeJsonValue(forged))]; await validateMentions(store, db, candidate, context);}
    assert.equal(await grants.noteReference(db, context, foreign), null); const revoked = await grants.grants(db, [group('readWrite', [page], true)], null); await validateMentions(store, db, input, revoked); assert.equal(await grants.noteReference(db, revoked, page), null);
  });
});
test('standalone_note_reference_keeps_its_existing_binding', async t => {
  const {store, page} = await fixture(t); await withDb(store, async db => {const context = await grants.grants(db, [{kind: 'note', resourceId: page}], null), input = mention(page); await resolve(db, store, input, context); const item = input[0]; assert.ok(item?.type === 'mention' && item.target.kind === 'file' && item.target.sourceId === context[0]!.sourceId); await validateMentions(store, db, input, context);});
});
test('display_address_cannot_replace_the_frozen_resource_identity', async t => {
  const {store, page} = await fixture(t); await withDb(store, async db => {const context = await grants.grants(db, [{kind: 'note', resourceId: page}], null), input = mention(page); if (input[0]?.type === 'mention' && input[0].target.kind === 'file') borrowMutable(input[0].target).sourceUrl = 'source://library/unrelated/file'; await resolve(db, store, input, context); assert.equal(record(must(record(must(decodeFixtureJson(UserInputSerde.encode(input[0]!)))).target)).sourceUrl, `source://notes/${page}`);});
});
