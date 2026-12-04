// A package that provides a kind of session reads the Agent records of that kind's
// conversations through one read-only Core participant (plan 5.18, third step, first
// item): the conversation with its bindings, a saved submission's sources and its
// image manifest. The packages below are ones Core has never seen. The binding kinds
// a database accepts are still the four Core names, so the sample kinds are two of
// them here; the packages only declare them.
import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {code, fixture, json, sdk, start, writePackage, type Fixture} from './plugin-data-fixture.mts';

const BACKEND = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
await serveBackend({
  async read_conversation({payload, callParticipant}) {return callParticipant('core.agent-sessions', 'readConversation', {conversationId: payload.conversationId});},
  async read_submission({payload, callParticipant}) {
    return callParticipant('core.agent-sessions', 'readSubmission', {conversationId: payload.conversationId, requestId: payload.requestId});
  },
  async read_action({payload, callParticipant}) {return callParticipant('core.agent-sessions', payload.action, payload.args);},
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;
const OPERATIONS = [['read_conversation', 'read'], ['read_submission', 'read'], ['read_action', 'read']] as const;
const PROVIDER = 'sample-sessions';
const OWNED = '10000000-0000-4000-8000-000000000a01', OTHER = '10000000-0000-4000-8000-000000000a02', UNBOUND = '10000000-0000-4000-8000-000000000a03';
const REQUEST = '10000000-0000-4000-8000-000000000a11', TURN = '10000000-0000-4000-8000-000000000a12', SNAPSHOT = '10000000-0000-4000-8000-000000000a13';
const MISSING = '10000000-0000-4000-8000-000000000af0', BROKEN = '10000000-0000-4000-8000-000000000a21';
const SHA = 'b'.repeat(64);
const ANCHORED = {kind: 'pageBlock', resourceId: 'page-1', sourceId: 'block:1', anchor: JSON.stringify({blockId: 'block-1', revision: 4})};
const PLAIN = {kind: 'pageBlock', resourceId: 'page-1', sourceId: 'block:2', anchor: null};

async function write(f: Fixture, id: string, kind: string, participants: readonly string[]): Promise<void> {
  await writePackage(join(f.packages, id), id, [], {
    // The scope of a session of the kind is confirmed by a read operation; here the reader itself.
    agent: {submissionKinds: [{kind, instructions: 'Synthetic page assistant.\n\n', check: 'read_conversation'}]},
    ...(participants.length === 0 ? {} : {participants}),
    backend: BACKEND, statements: {}, operations: OPERATIONS,
  });
}
type Application = Awaited<ReturnType<typeof start>>;
/** The three reads of one application run, each for the package named. */
function reads(app: Application) {
  const run = (operation: string, payload: object, id = PROVIDER) => app.run(operation, payload as never, undefined, id);
  return {
    conversation: (conversationId: string, id?: string) => run('read_conversation', {conversationId}, id),
    submission: (conversationId: string, requestId: string, id?: string) => run('read_submission', {conversationId, requestId}, id),
    action: (action: string, args: object) => run('read_action', {action, args}),
  };
}

test('a package reads the bindings, submission sources and images of the conversations of the kinds it provides, and nothing else', async t => {
  const f = await fixture(t);
  await write(f, PROVIDER, 'note', ['core.agent-sessions']);
  // Declares another kind: the provider's conversations are not its to read.
  await write(f, 'sample-bystander', 'readingNote', ['core.agent-sessions']);
  // Provides the kind but does not declare the participant.
  await write(f, 'sample-undeclared', 'note', []);
  const app = await start(t, f, 15_000), first = reads(app);
  for (const id of [OWNED, OTHER, UNBOUND]) await app.core(`insert into agent_conversations (id, title) values ('${id}', 'Synthetic conversation');`);
  await app.core(`insert into agent_conversation_bindings (conversation_id, resource_kind, resource_id) values ('${OWNED}', 'note', 'page-1');`);

  // 1. The conversation with its bindings; an unknown request has no submission.
  assert.deepEqual(json(await first.conversation(OWNED)), {archived: false, bindings: [{kind: 'note', resourceId: 'page-1'}]});
  assert.equal(await first.submission(OWNED, REQUEST), null);

  // 2. A saved submission: its identity, its sources with decoded anchors, and its images by ordinal.
  const saved = (input: JsonValue) => `insert into agent_submissions (conversation_id, request_id, turn_id, context_snapshot_id, schema_version, input_json)
    values ('${OWNED}', '${REQUEST}', '${TURN}', '${SNAPSHOT}', 1, '${JSON.stringify(input)}');`;
  await app.core(saved({text: 'Synthetic request', context: [ANCHORED, PLAIN], model: {providerId: 'sample', modelId: 'synthetic', revision: null}} as never));
  await app.core(`insert into agent_submission_images (conversation_id, request_id, source_id, content_sha256, media_type, byte_size, ordinal) values
    ('${OWNED}', '${REQUEST}', 'picture-2', '${SHA}', 'image/png', 2048, 1), ('${OWNED}', '${REQUEST}', 'picture-1', '${SHA}', 'image/png', 68, 0);`);
  const record = {
    turnId: TURN, contextSnapshotId: SNAPSHOT,
    sources: [{kind: 'pageBlock', resourceId: 'page-1', sourceId: 'block:1', anchor: {blockId: 'block-1', revision: 4}}, PLAIN],
    images: [{sourceId: 'picture-1', contentSha256: SHA, mediaType: 'image/png', byteSize: '68', ordinal: 0},
      {sourceId: 'picture-2', contentSha256: SHA, mediaType: 'image/png', byteSize: '2048', ordinal: 1}],
  };
  assert.deepEqual(json(await first.submission(OWNED, REQUEST)), record);

  // The same after a cold reopen, for a conversation that was archived meanwhile.
  await app.core(`update agent_conversations set archived = 1 where id = '${OWNED}';`);
  await app.close();
  const again = await start(t, f, 15_000), reopened = reads(again);
  assert.deepEqual(json(await reopened.conversation(OWNED)), {archived: true, bindings: [{kind: 'note', resourceId: 'page-1'}]});
  assert.deepEqual(json(await reopened.submission(OWNED, REQUEST)), record);

  // 3. Conversations of other kinds, unbound conversations and missing ones are refused.
  await assert.rejects(() => reopened.conversation(OTHER), code('plugin_participant_scope_denied'));
  await assert.rejects(() => reopened.conversation(UNBOUND), code('plugin_participant_scope_denied'));
  await assert.rejects(() => reopened.submission(OWNED, REQUEST, 'sample-bystander'), code('plugin_participant_scope_denied'));
  await assert.rejects(() => reopened.conversation(MISSING), code('not_found'));

  // 4. The package has to declare the participant, the requests have to be well formed,
  //    and the participant offers no action that writes.
  await assert.rejects(() => reopened.conversation(OWNED, 'sample-undeclared'), code('plugin_participant_denied'));
  await assert.rejects(() => reopened.action('readConversation', {}), code('invalid_input'));
  await assert.rejects(() => reopened.action('readSubmission', {conversationId: OWNED}), code('invalid_input'));
  await assert.rejects(() => reopened.action('writeSubmission', {conversationId: OWNED}), code('plugin_participant_action_unavailable'));

  // 5. A stored record that is not a submission's input is a storage failure, not an empty answer.
  //    The broken record has its own request and turn identities.
  await again.core(saved({text: 'Synthetic request', context: 'none'} as never)
    .replace(`'${REQUEST}', '${TURN}', '${SNAPSHOT}'`,
      `'${BROKEN}', '10000000-0000-4000-8000-000000000a22', '10000000-0000-4000-8000-000000000a23'`));
  await assert.rejects(() => reopened.submission(OWNED, BROKEN), code('storage_error'));
});
