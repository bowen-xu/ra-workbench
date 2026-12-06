// A package that provides a kind of session prepares a submission of that kind in its
// own transaction and settles Core's records through one Core participant (plan 5.18,
// third step, third item): whether the preparation is settled, the submission with its
// grants, and the receipt with its epoch. The package below is one Core has never seen.
// The binding kinds a database accepts are still the four Core names, so the sample kind
// is one of them here; the package only declares it.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {SubmissionInputSerde, type SubmissionInput} from '@research-assistant/agent-core/submission';
import {code, fixture, json, sdk, start, writePackage} from './plugin-data-fixture.mts';

const BACKEND = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
await serveBackend({
  async read_action({payload, callParticipant}) {return callParticipant('core.agent-sessions', payload.action, payload.args);},
  async write_action({payload, callParticipant}) {return callParticipant('core.agent-sessions', payload.action, payload.args);},
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;
const OPERATIONS = [['read_action', 'read'], ['write_action', 'write']] as const;
const PROVIDER = 'sample-preparing';
const OWNED = '10000000-0000-4000-8000-000000000b01', OTHER = '10000000-0000-4000-8000-000000000b02', MISSING = '10000000-0000-4000-8000-000000000bf0';
const REQUEST = '10000000-0000-4000-8000-000000000b11';
const FAMILY = 'agent.sample.submission.prepare', FINGERPRINT = 'a'.repeat(64), TEXT = 'Explain the block';
const IDENTITY = {scope: 'sample', resourceId: 'item-1', revision: 'r1'};

/** The host's part of the record, as Core freezes it before it asks the package. */
const HOST = decodeJsonValue(SubmissionInputSerde.encode({remoteCompactionV2: null, userInput: [], skillInstructions: [], text: TEXT,
  model: {providerId: 'sample', modelId: 'synthetic', revision: null}, reasoningEffort: null, serviceTier: null, context: [], instructions: [], instructionConfigs: [], skills: []} as SubmissionInput));
const SOURCES: JsonValue = [{sourceId: 'page:1', kind: 'note', resourceId: 'item-1', revision: 'r1', anchor: JSON.stringify({pageId: 'page-1', revision: 4}), text: 'The page text.'}];
const receipt = {operationId: REQUEST, family: FAMILY, version: 1, fingerprint: FINGERPRINT};
const lookup = (overrides: object = {}) => ({...receipt, conversationId: OWNED, requestId: REQUEST, expectedEpoch: null, text: TEXT, userInput: [], phase: 'sample-lookup', ...overrides});
const submission = (overrides: object = {}) => ({conversationId: OWNED, requestId: REQUEST, host: HOST, context: SOURCES, images: [], identity: IDENTITY, phase: 'sample-prepare', ...overrides});

type Application = Awaited<ReturnType<typeof start>>;
const reads = (app: Application) => (action: string, args: unknown, id = PROVIDER) => app.run('read_action', {action, args} as never, undefined, id);
const writes = (app: Application) => (action: string, args: unknown, requestId = REQUEST, id = PROVIDER) => app.run('write_action', {action, args} as never, requestId, id);
/** What Core itself stored for the request. */
async function stored(app: Application) {
  const guard = await app.store.connection();
  try {
    const db = guard.raw;
    return {
      submissions: (await db.all('select request_id, turn_id, context_snapshot_id from agent_submissions where conversation_id=?1', OWNED)).length,
      grants: (await db.all('select g.turn_id from agent_turn_resource_grants g join agent_submissions s on s.turn_id=g.turn_id where s.conversation_id=?1', OWNED)).length,
      receipt: await db.get('select epoch, kind, version, hex(fingerprint) as fingerprint, sql_fence_position from data_sql_operation_receipts where operation_id=?1', REQUEST)
        .then(row => row === undefined || row.fingerprint === null || row.sql_fence_position === null ? undefined
          : {epoch: row.epoch, kind: row.kind, version: row.version, fingerprint: String(row.fingerprint).toLowerCase(), sql_fence_position: BigInt(row.sql_fence_position as number)}),
      input: await db.get('select input_json from agent_submissions where conversation_id=?1 and request_id=?2', OWNED, REQUEST),
    };
  } finally {await guard.close();}
}

test('a package settles the submission, its grants and the receipt of a preparation through the participant, and reads what is settled', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, PROVIDER), PROVIDER, [], {
    agent: {submissionKinds: [{kind: 'note', instructions: 'Synthetic page assistant.\n\n', check: 'read_action', prepare: 'write_action', lookup: 'read_action'}]},
    participants: ['core.agent-sessions'], backend: BACKEND, statements: {}, operations: OPERATIONS,
  });
  const app = await start(t, f, 15_000), read = reads(app), write = writes(app);
  for (const id of [OWNED, OTHER]) await app.core(`insert into agent_conversations (id, title) values ('${id}', 'Synthetic conversation');`);
  await app.core(`insert into agent_conversation_bindings (conversation_id, resource_kind, resource_id) values ('${OWNED}', 'note', 'item-1'), ('${OTHER}', 'readingNote', 'item-2');`);

  // 1. Nothing is settled, and the participant states the epoch and fence of the transaction.
  const epochGuard = await app.store.connection();
  let epoch: unknown;
  try {epoch = (await epochGuard.raw.get('select epoch from data_runtime_state where singleton=1'))!.epoch;} finally {await epochGuard.close();}
  const first = json(await read('lookupPreparation', lookup()));
  assert.equal(first.receipt, false); assert.equal(first.epoch, epoch); assert.match(String(first.sqlFence), /^\d+$/u);
  assert.deepEqual(await stored(app), {submissions: 0, grants: 0, receipt: undefined, input: undefined});
  // Asked about its records (`records`), Core also says they hold nothing of the request.
  assert.deepEqual(json(await read('lookupPreparation', lookup({records: true}))), {epoch, sqlFence: first.sqlFence, receipt: false, record: false, orphaned: false});

  // 2. The actions that write are not for a read operation; an unknown action is not offered.
  await assert.rejects(() => read('insertSubmission', submission()), code('plugin_participant_read_only'));
  await assert.rejects(() => read('recordReceipt', receipt), code('plugin_participant_read_only'));
  await assert.rejects(() => read('prepareSubmission', {}), code('plugin_participant_action_unavailable'));

  // 3. The submission, then the receipt: each in the package's transaction.
  const inserted = json(await write('insertSubmission', submission()));
  assert.deepEqual(Object.keys(inserted).sort(), ['contextSnapshotId', 'turnId']);
  assert.match(String(inserted.turnId), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
  assert.match(String(inserted.contextSnapshotId), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
  const afterInsert = await stored(app);
  assert.equal(afterInsert.submissions, 1); assert.equal(afterInsert.grants, 1); assert.equal(afterInsert.receipt, undefined);
  assert.deepEqual(JSON.parse(String(afterInsert.input!.input_json)).context, SOURCES);
  // Between the two writes Core's records hold the submission without its receipt. A package that
  // asks (`records`) is told what they hold — the manifest cascades with its submission, so it is
  // never there alone — and one that does not is told only that nothing is settled.
  assert.deepEqual(json(await read('lookupPreparation', lookup({records: true}))), {epoch, sqlFence: first.sqlFence, receipt: false, record: true, orphaned: false});
  assert.deepEqual(json(await read('lookupPreparation', lookup())), {epoch, sqlFence: first.sqlFence, receipt: false});
  // Each write is an operation of its own to Core, identified by its request; the receipt is a separate one.
  const recorded = json(await write('recordReceipt', {...receipt, phase: 'sample-prepare'}, randomUUID()));
  assert.deepEqual(recorded, {epoch, sqlFence: first.sqlFence});
  assert.deepEqual((await stored(app)).receipt, {epoch, kind: FAMILY, version: 1, fingerprint: FINGERPRINT, sql_fence_position: BigInt(first.sqlFence)});
  assert.deepEqual(Object.keys((await stored(app)).receipt!).sort(), ['epoch', 'fingerprint', 'kind', 'sql_fence_position', 'version']);
  assert.deepEqual(json(await read('lookupPreparation', lookup())), {epoch, sqlFence: first.sqlFence, receipt: true});

  // 4. The settled record is the one the request prepared; anything else is corruption, and an epoch or an identity that is not the current one is a conflict.
  /** The failure keeps its class, the cause the participant names and the request's identity. */
  const detail = (run: Promise<unknown>, expected: string, cause_ = expected) => assert.rejects(run, (cause: unknown) => {
    const value = json((cause as {details?: JsonValue}).details);
    assert.equal((cause as {code: string}).code, expected); assert.equal(value.safeCause, cause_); assert.equal(value.operationId, REQUEST); assert.equal(value.epoch, epoch); return true;
  });
  await detail(read('lookupPreparation', lookup({text: 'Another text'})), 'corrupt', 'submission_result_invalid');
  await detail(read('lookupPreparation', lookup({userInput: [{type: 'text', text: 'Another input', textElements: []}]})), 'corrupt', 'submission_result_invalid');
  await detail(read('lookupPreparation', lookup({expectedEpoch: randomUUID()})), 'conflict', 'data_epoch_changed');
  await detail(read('lookupPreparation', lookup({fingerprint: 'b'.repeat(64)})), 'conflict', 'operation_id_content_changed');
  await detail(read('lookupPreparation', lookup({family: FAMILY + '.other'})), 'conflict', 'operation_id_content_changed');

  // 5. The package reads only conversations of the kinds it declares, and the requests have to be well formed.
  await assert.rejects(() => read('lookupPreparation', lookup({conversationId: OTHER})), code('plugin_participant_scope_denied'));
  // A conversation that does not exist is named so; the package decides what that means for its scope.
  await assert.rejects(() => read('lookupPreparation', lookup({conversationId: MISSING})), code('not_found'));
  await assert.rejects(() => read('lookupPreparation', lookup({fingerprint: 'not-a-fingerprint'})), code('invalid_input'));
  await assert.rejects(() => read('lookupPreparation', lookup({version: 0})), code('invalid_input'));
  await assert.rejects(() => read('lookupPreparation', {conversationId: OWNED}), code('invalid_input'));
  await assert.rejects(() => read('lookupPreparation', lookup({records: 'yes'})), code('invalid_input'));
  await assert.rejects(() => read('lookupPreparation', null), code('invalid_input'));
  // A submission without any content, or with a context that does not assemble, is refused and leaves nothing behind.
  await assert.rejects(() => writes(app)('insertSubmission', submission({context: []}), randomUUID()), code('invalid'));
  await assert.rejects(() => writes(app)('insertSubmission', submission({context: [{sourceId: '', kind: 'note', resourceId: 'item-1', revision: 'r1', anchor: null, text: 'x'}]}), randomUUID()), code('invalid'));
  await assert.rejects(() => writes(app)('insertSubmission', submission({identity: {...IDENTITY, scope: ''}}), randomUUID()), code('invalid'));
  assert.equal((await stored(app)).submissions, 1);

  // 5b. A failure of the SQL layer keeps its evidence: the record's own step, named after the caller's, the cause, and the codes SQLite gave.
  // The operation rolls back and nothing of the record stays behind.
  const refusedId = randomUUID();
  await app.core("create trigger contract_refuse_submission before insert on agent_submissions begin select raise(abort, 'synthetic refusal'); end;");
  try {
    await assert.rejects(() => writes(app)('insertSubmission', submission({requestId: refusedId}), refusedId), (cause: unknown) => {
      const value = json((cause as {details?: JsonValue}).details);
      // (Core does not pass a `code` key of a package's details back, so the declared code alone names the class.)
      assert.equal((cause as {code: string}).code, 'unavailable');
      assert.equal(value.phase, 'sample-prepare-record'); assert.equal(value.safeCause, 'sql_registration_failed');
      assert.equal(value.sqliteCode, 'ConstraintViolation'); assert.equal(value.sqliteExtendedCode, 1811);
      assert.equal(value.operationId, refusedId); assert.equal(value.epoch, epoch); return true;
    });
  } finally {await app.core('drop trigger contract_refuse_submission');}
  assert.equal((await stored(app)).submissions, 1);
  // A refusal of the record's content is not a failure of the SQL layer: it keeps the participant's name at the caller's step.
  await assert.rejects(() => writes(app)('insertSubmission', submission({requestId: randomUUID(), context: [{sourceId: '', kind: 'note', resourceId: 'item-1', revision: 'r1', anchor: null, text: 'x'}]}), randomUUID()),
    (cause: unknown) => {const value = json((cause as {details?: JsonValue}).details); assert.equal((cause as {code: string}).code, 'invalid'); assert.equal(value.phase, 'sample-prepare'); assert.equal(value.safeCause, 'submission_context_invalid'); return true;});
  assert.equal((await stored(app)).submissions, 1);

  // 6. A request whose identity is reused for other content is refused before anything runs; the same content settles once.
  await assert.rejects(() => write('insertSubmission', submission({context: []})), code('plugin_operation_request_reused'));
  // The receipt of an identity is written once.
  await detail(write('recordReceipt', {...receipt, phase: 'sample-prepare'}, randomUUID()), 'unavailable', 'sql_registration_failed');

  // 7. The same after a cold reopen.
  await app.close();
  const again = await start(t, f, 15_000);
  assert.deepEqual(json(await reads(again)('lookupPreparation', lookup())), {epoch, sqlFence: first.sqlFence, receipt: true});
  assert.equal((await stored(again)).submissions, 1);
  // A turn without its grants is not a settled record.
  await again.core('delete from agent_turn_resource_grants');
  await detail(reads(again)('lookupPreparation', lookup()), 'corrupt', 'submission_result_invalid');
});

  // A resource's instruction trust, and the queue part of a writing preparation, go through the same participant.
  test('a writing preparation reads trust and settles the queue check through the same participant', async t => {
    const f = await fixture(t);
    await writePackage(join(f.packages, PROVIDER), PROVIDER, [], {
      agent: {submissionKinds: [{kind: 'manuscript', instructions: 'Synthetic document assistant.\n\n', check: 'read_action', prepare: 'write_action', lookup: 'read_action'}]},
      participants: ['core.agent-sessions'], backend: BACKEND, statements: {}, operations: OPERATIONS,
    });
    const app = await start(t, f, 15_000), read = reads(app), write = writes(app);
    await app.core(`insert into agent_conversations (id, title) values ('${OWNED}', 'Synthetic conversation');`);
    // The conversation is bound to the resource, as a session of the kind is.
    await app.core(`insert into agent_conversation_bindings (conversation_id, resource_kind, resource_id) values ('${OWNED}', 'manuscript', '10000000-0000-4000-8000-000000000c01');`);
    // The resource the trust record is about, with the record itself.
    const resource = '10000000-0000-4000-8000-000000000c01';
    await app.core(`insert into research_projects(id, title, summary, created_at) values ('project-c', 'Synthetic', '', 'now');`);
    await app.core(`insert into manuscripts(id, project_id, title, root_path, created_at, updated_at) values ('${resource}', 'project-c', 'Synthetic document', 'main.tex', 'now', 'now');`);
    await app.core(`insert into agent_manuscript_instruction_trust(manuscript_id, revision, granted, canonical_path, device, inode, updated_at) values ('${resource}', 1, 1, '/synthetic/workspace', '18446744073709551615', '42', 'now');`);

    // The state of the record, as the package matches it against the workspace identity it reads itself.
    assert.deepEqual(json(await read('readInstructionTrust', {resourceId: resource, phase: 'sample-trust'})),
      {trust: {revision: '1', granted: true, canonicalPath: '/synthetic/workspace', device: '18446744073709551615', inode: '42'}});
    // A resource without a record has none.
    assert.deepEqual(json(await read('readInstructionTrust', {resourceId: OTHER, phase: 'sample-trust'})), {trust: null});
    // The phase is the caller's name for its step; a missing one is named by the participant.
    const unnamed = json(await read('readInstructionTrust', {resourceId: resource}));
    assert.deepEqual(unnamed, {trust: {revision: '1', granted: true, canonicalPath: '/synthetic/workspace', device: '18446744073709551615', inode: '42'}});

    // A preparation that continues no compaction states so, and the record settles as usual.
    // The parts of the record the package materializes merge with the host's frozen facts: a
    // workspace skill the package selected, with its prompt, rides beside the host's parts and
    // answers to the same validation a host-frozen record answers to.
    const IDENTITY = {environment_id: 'manuscript:10000000-0000-4000-8000-000000000c01', source_id: '.agents/skills/review/SKILL.md', revision: 'r1'};
    const SKILL = {descriptor: {identity: IDENTITY, name: 'review', description: 'Review prose.', allow_implicit_invocation: false}, explicit: true};
    const PROMPT = {identity: IDENTITY, name: 'review', contents: 'Prompt body.'};
    const requestId = randomUUID();
    const merged = json(await writes(app)('insertSubmission', submission({requestId, skills: [SKILL], skillInstructions: [PROMPT]}), requestId));
    assert.match(String(merged.turnId), /^[0-9a-f-]{36}$/u);
    await assert.rejects(() => writes(app)('insertSubmission', submission({instructions: 'all of it'}), randomUUID()), code('invalid_input'));
    // A prompt without its selected skill is refused, as a host-frozen one is.
    await assert.rejects(() => writes(app)('insertSubmission', submission({skills: [SKILL], skillInstructions: [{...PROMPT, name: 'other'}]}), randomUUID()), code('invalid'));
    // The request must say what its compaction revision is, as a number in text.
    await assert.rejects(() => writes(app)('insertSubmission', submission({compaction: {expectedRevision: 'soon'}}), randomUUID()), code('invalid_input'));
    await assert.rejects(() => writes(app)('insertSubmission', submission({compaction: {expectedRevision: '-1'}}), randomUUID()), code('invalid_input'));

    // The selections outside the package's own kind are the shared engine's to materialize; one of its own kind is refused, and one the engine cannot see is skipped.
    // A preparation that continues no compaction states so, and the record settles as usual.
    const inserted = json(await write('insertSubmission', submission({compaction: {expectedRevision: null}})));
    assert.match(String(inserted.turnId), /^[0-9a-f-]{36}$/u);
    // The queue part of a writing preparation is Core's own check: a revision the queue does not hold is a conflict,
    // and the record is not written. The refusal is stated as the host's own materialization stated it — the
    // materialization's step of the caller's, with the cause that classification named — so the application reads it
    // as it read the same refusal before.
    /** The failure keeps its class and the cause the participant names. */
    const conflict = (run: Promise<unknown>) => assert.rejects(run, (cause: unknown) => {
      const value = json((cause as {details?: JsonValue}).details);
      assert.equal((cause as {code: string}).code, 'conflict'); assert.equal(value.safeCause, 'writing_input_changed');
      assert.equal(value.phase, 'sample-prepare-materialize'); return true;
    });
    await conflict(writes(app)('insertSubmission', submission({compaction: {expectedRevision: '7'}, text: '/compact'}), randomUUID()));
    await conflict(writes(app)('insertSubmission', submission({compaction: {expectedRevision: '7'}}), randomUUID()));
    assert.equal((await stored(app)).submissions, 2) // the settled preparation and the merged record;
    assert.deepEqual(json(await read('materializeContext', {resourceId: resource, resources: [], phase: 'sample-context'})), {sources: []});
    await assert.rejects(() => read('materializeContext', {resourceId: resource, phase: 'sample-context',
      resources: [{kind: 'manuscript', resourceId: resource, parts: [], newMemberAccess: 'readWrite', groupAccess: 'readWrite'}]}), code('invalid_input'));
    assert.deepEqual(json(await read('materializeContext', {resourceId: resource, phase: 'sample-context',
      resources: [{kind: 'paper', resourceId: '10000000-0000-4000-8000-000000000cf0', attachmentId: null, pageIndex: null}]})), {sources: []});
    await assert.rejects(() => read('materializeContext', {resourceId: resource, resources: 'everything'}), code('invalid_input'));
  });
