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
import {WorkspaceSubmissionService} from '../../src/agent/workspace-submission.mts';
import * as writingQueue from '../../src/agent/workspace-queue.mts';
import {command, commandFingerprint} from '../../src/agent/repository/input-queue/preview-prepare/types.mts';
import {prepareCommand} from '../../src/agent/repository/input-queue/queued-compaction/types.mts';
import {prepareReceiptIdentity} from '../../src/data-interface/sql-immediate/queued-compaction.mts';
import {Snapshot} from '../../src/agent/repository/input-queue.mts';
import {SessionKindProviders} from '../../src/agent/session-kinds.mts';
import {labelIdentity} from '../../src/agent/context-session/label-questions.mts';

const BACKEND = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
await serveBackend({
  async read_action({payload, callParticipant}) {return callParticipant('core.agent-sessions', payload.action, payload.args);},
  async write_action({payload, callParticipant}) {return callParticipant('core.agent-sessions', payload.action, payload.args);},
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;
const OPERATIONS = [['read_action', 'read'], ['write_action', 'write']] as const;
// The same, with the answer to Core's question about the scope of a session of the kind, which a package gives from its own records: this one confirms the one resource it knows.
const SCOPE_BACKEND = `#!/usr/bin/env node
import {serveBackend, BackendFailure} from ${JSON.stringify(sdk)};
await serveBackend({
  async read_action({payload, callParticipant}) {return callParticipant('core.agent-sessions', payload.action, payload.args);},
  async write_action({payload, callParticipant}) {return callParticipant('core.agent-sessions', payload.action, payload.args);},
  async check_action({payload}) {if (payload.resourceId !== '10000000-0000-4000-8000-000000000c02') throw new BackendFailure('unbound', 'Synthetic scope refused.'); return null;},
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;
const PROVIDER = 'sample-preparing';
const OWNED = '10000000-0000-4000-8000-000000000b01', OTHER = '10000000-0000-4000-8000-000000000b02', MISSING = '10000000-0000-4000-8000-000000000bf0';
const REQUEST = '10000000-0000-4000-8000-000000000b11';
const FAMILY = 'agent.sample.submission.prepare', FINGERPRINT = 'a'.repeat(64), TEXT = 'Explain the block';
const IDENTITY = {scope: 'sample', resourceId: 'item-1', revision: 'r1'};

/** The host's part of the record for a request with a text, as Core freezes it before it asks the package. */
const hostOf = (text: string) => decodeJsonValue(SubmissionInputSerde.encode({remoteCompactionV2: null, userInput: [], skillInstructions: [], text,
  model: {providerId: 'sample', modelId: 'synthetic', revision: null}, reasoningEffort: null, serviceTier: null, context: [], instructions: [], instructionConfigs: [], skills: []} as SubmissionInput));
const HOST = hostOf(TEXT);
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
    await app.core(`insert into agent_workspace_instruction_trust(resource_id, revision, granted, canonical_path, device, inode, updated_at) values ('${resource}', 1, 1, '/synthetic/workspace', '18446744073709551615', '42', 'now');`);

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
      assert.equal((cause as {code: string}).code, 'conflict'); assert.equal(value.safeCause, 'workspace_input_changed');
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
    await app.core(`insert into note_pages(id,title,created_at,updated_at) values ('${OWNED}','Original','now','now');`);
    const selected = {kind: 'note' as const, resourceId: OWNED}, identity = labelIdentity(selected);
    const observations = {resourceId: resource, selections: [identity], labels: new Map([[identity, 'Observed']])};
    const packageKey = app.packages.find(item => (item.manifest as {id: string}).id === PROVIDER)!.packageKey;
    const materialize = (resources: JsonValue[], resourceId = resource) => app.service.run({packageKey, capability: 'sample.storage', operation: 'read_action',
      payload: {action: 'materializeContext', args: {resourceId, resources}}, preparationObservations: observations});
    const observed = json(await materialize([selected]));
    assert.equal(JSON.parse(observed.sources[0].text).label, 'Observed');
    await assert.rejects(() => materialize([{...selected, resourceId: OTHER}]), code('invalid_input'));
    await assert.rejects(() => materialize([selected, selected]), code('invalid_input'));
    await assert.rejects(() => materialize([selected], OTHER), code('invalid_input'));
  });

  // The queue's part of a writing preparation (plan 5.18, fourth step, eighth slice): the preview of a
  // queued message and a queued compaction state the family with the identity of the receipt they are
  // settled under and the queue's part of the request — Core's frozen command, the input it claims and
  // the revisions it expects. The participant verifies the command against what the record states and
  // against the receipt's identity, admits the request before the record is written — as the queue's own
  // preparation admitted it — and books the queue's records after it, as that preparation booked them.
  test("a writing preparation of one of the queue's families is admitted before its record and booked after it, under the identity of its receipt", async t => {
    const f = await fixture(t);
    await writePackage(join(f.packages, PROVIDER), PROVIDER, [], {
      agent: {submissionKinds: [{kind: 'manuscript', instructions: 'Synthetic document assistant.\n\n', check: 'check_action', prepare: 'write_action', lookup: 'read_action'}]},
      participants: ['core.agent-sessions'], backend: SCOPE_BACKEND, statements: {}, operations: [...OPERATIONS, ['check_action', 'read'] as const],
    });
    const app = await start(t, f, 15_000), read = reads(app), write = writes(app);
    const RESOURCE = '10000000-0000-4000-8000-000000000c02';
    // The identity of the context a writing record assembles: the manuscript the conversation is bound to, as the command states it.
    const MANUSCRIPT = {...IDENTITY, resourceId: RESOURCE};
    /** The application's store, with the kinds the selected packages provide and the runner that asks them, as the application composes it. */
    const composed = async (opened: Application) => {
      const declared = (await Promise.all(opened.packages.map(item => opened.service.declaration(item.packageKey)))).filter(item => item !== undefined);
      const kinds = SessionKindProviders.new(declared, call => opened.service.run(call));
      return opened.store.withSessionKinds(kinds.providers ?? undefined);
    };
    const store = await composed(app);
    /** A conversation bound to the manuscript, as the conversation of a writing session is. */
    const bound = async (): Promise<string> => {
      const conversation = randomUUID();
      await app.core(`insert into agent_conversations (id, title) values ('${conversation}', 'Synthetic conversation');`);
      await app.core(`insert into agent_conversation_bindings (conversation_id, resource_kind, resource_id) values ('${conversation}', 'manuscript', '${RESOURCE}');`);
      return conversation;
    };
    /** A message queued for a conversation, as the application queues one. */
    const queued = async (conversation: string, text: string): Promise<{inputId: string; revision: bigint}> => {
      const service = () => WorkspaceSubmissionService.fromAppStore(store);
      const before = (await writingQueue.agentReadWorkspaceInputQueue(service(), {conversationId: conversation, manuscriptId: RESOURCE})).queue;
      const inputId = randomUUID();
      const edited = await writingQueue.edit(service(), new writingQueue.EditRequest(conversation, RESOURCE, randomUUID(), before.revision, null, {type: 'add', inputId, text, userInput: []}));
      return {inputId, revision: edited.queue.revision};
    };
    /** What the queue keeps for a conversation: its records of a preparation, the frozen revision of a compaction, and its own revision. */
    const kept = async (keptIn: typeof store, conversation: string) => {
      const guard = await keptIn.connection();
      try {
        const db = guard.raw;
        const receipts = await db.all('select request_id, command_json, result_json from agent_input_queue_receipts where conversation_id=?1 and command_json like "{%"', conversation);
        return {
          submissions: (await db.all('select request_id from agent_submissions where conversation_id=?1', conversation)).length,
          previews: (await db.all('select input_id from agent_input_queue_previews where conversation_id=?1', conversation)).length,
          origins: (await db.all('select request_id from agent_queue_submission_origins where conversation_id=?1', conversation)).length,
          receipts: receipts.map(row => {const snapshot = Snapshot.decode(String(row.result_json), conversation); return {requestId: String(row.request_id), command: String(row.command_json), preparing: snapshot.preparing(), revision: snapshot.revision().toString()};}),
          compactions: (await db.all('select request_id, expected_revision from agent_compaction_preparations where conversation_id=?1', conversation)).map(row => [String(row.request_id), String(row.expected_revision)]),
          revision: String((await db.get('select revision from agent_input_queues where conversation_id=?1', conversation))?.revision),
          sql: (await db.all('select kind from data_sql_operation_receipts where operation_id in (select request_id from agent_input_queue_receipts where conversation_id=?1 and command_json like "{%")', conversation)).map(row => String(row.kind)),
        };
      } finally {await guard.close();}
    };
    const epochGuard = await app.store.connection();
    let epoch: unknown;
    try {epoch = (await epochGuard.raw.get('select epoch from data_runtime_state where singleton=1'))!.epoch;} finally {await epochGuard.close();}
    /** The failure keeps its class, the step of the queue, the request's identity and the transaction's epoch; a refusal of the domain names the code Core's operation raised. */
    const refused = (run: Promise<unknown>, expected: string, phase: string, safeCause: string, operationId: string, domainCode: unknown = undefined) => assert.rejects(run, (cause: unknown) => {
      const value = json((cause as {details?: JsonValue}).details);
      assert.equal((cause as {code: string}).code, expected); assert.equal(value.phase, phase); assert.equal(value.safeCause, safeCause);
      assert.equal(value.domainCode, domainCode); assert.equal(value.operationId, operationId); assert.equal(value.epoch, epoch); return true;
    });
    const malformed = (run: Promise<unknown>) => assert.rejects(run, code('invalid_input'));

    // 1. The preview of the first of two queued messages: Core's frozen command of the request, bound to the identity of the queue's receipt.
    const conversation = await bound(), first = await queued(conversation, 'Explain later'), second = await queued(conversation, 'Explain after');
    // The queue's revision, as a request reads it before it states the one it expects.
    let current = second.revision;
    const preview = (requestId: string, input: {inputId: string}, revision: bigint = current) => {
      const frozen = command({conversationId: conversation, manuscriptId: RESOURCE, inputId: input.inputId, requestId, expectedQueueRevision: revision, requestJson: {}});
      return {requestId, host: hostOf('Explain later'), family: 'agent.queue.preview.prepare', version: 1, fingerprint: Buffer.from(commandFingerprint(frozen)).toString('hex'),
        queue: {inputId: input.inputId, expectedQueueRevision: revision.toString(), command: frozen}};
    };
    /** The queue's part of a record, as either family states it beside the record's own fields. */
    const part = ({family, version, fingerprint, queue}: {family: string; version: number; fingerprint: string; queue: object}) => ({family, version, fingerprint, queue});
    const nothing = {submissions: 0, previews: 0, origins: 0, receipts: [], compactions: [], revision: current.toString(), sql: []};
    {
      const stated = preview(randomUUID(), first), id = randomUUID();
      const record = (overrides: object, requestId = stated.requestId) => submission({identity: MANUSCRIPT, conversationId: conversation, requestId, ...part(stated), ...overrides});
      // The stated command must be Core's encoding of what the record states; the receipt's identity must be the command's.
      await malformed(write('insertSubmission', record({queue: {...stated.queue, command: '{}'}}), id));
      await malformed(write('insertSubmission', record({fingerprint: 'b'.repeat(64)}), id));
      await malformed(write('insertSubmission', record({queue: {...stated.queue, inputId: second.inputId}}), id));
      await malformed(write('insertSubmission', record({queue: {...stated.queue, command: 'not a command'}}), id));
      await malformed(write('insertSubmission', record({queue: {inputId: stated.queue.inputId, expectedQueueRevision: stated.queue.expectedQueueRevision}}), id));
      // A revision is the decimal text of an integer; the compaction's revision is not a preview's to state; a family that is not one of the queue's states no queue part; the two purposes are not stated together.
      await malformed(write('insertSubmission', record({queue: {...stated.queue, expectedQueueRevision: '03'}}), id));
      await malformed(write('insertSubmission', record({queue: {...stated.queue, expectedRevision: '0'}}), id));
      await malformed(write('insertSubmission', record({family: FAMILY}), id));
      await malformed(write('insertSubmission', record({compaction: {expectedRevision: '0'}}), id));
      await malformed(write('insertSubmission', record({family: 'agent.queue.preview.prepare', version: 0}), id));
      // The request the record names is the command's.
      await malformed(write('insertSubmission', record({requestId: randomUUID()})));
      assert.deepEqual(await kept(store, conversation), nothing);
    }
    // 2. The queue admits the request before anything is written: the input must be the queue's head, at the revision the request expects.
    {
      const behind = {...preview(randomUUID(), second), host: hostOf('Explain after')};
      await refused(write('insertSubmission', submission({identity: MANUSCRIPT, conversationId: conversation, requestId: behind.requestId, ...part(behind), host: behind.host}), behind.requestId), 'conflict', 'queue-prepare', 'queue_refused', behind.requestId, 'Conflict');
      const stale = preview(randomUUID(), first, current + 7n);
      await refused(write('insertSubmission', submission({identity: MANUSCRIPT, conversationId: conversation, requestId: stale.requestId, ...part(stale)}), stale.requestId), 'conflict', 'queue-prepare', 'queue_refused', stale.requestId, 'Conflict');
      assert.deepEqual(await kept(store, conversation), nothing);
    }
    // The record's content is refused with the participant's own names, in a queue's family as in the ordinary one: at the caller's step, without the queue's answer. The caller states the refusal for the family it serves.
    {
      const empty = preview(randomUUID(), first);
      await refused(write('insertSubmission', submission({identity: MANUSCRIPT, conversationId: conversation, requestId: empty.requestId, ...part(empty), host: empty.host, context: []}), empty.requestId), 'invalid', 'sample-prepare', 'submission_empty', empty.requestId);
      assert.deepEqual(await kept(store, conversation), nothing);
    }
    // 3. The record and the queue's records of it: the submission's origin, the queue at its prepared head and the preview's claim, then the queue's receipt of the request with Core's frozen command.
    const stated = preview(randomUUID(), first);
    assert.match(String(json(await write('insertSubmission', submission({identity: MANUSCRIPT, conversationId: conversation, requestId: stated.requestId, ...part(stated), host: stated.host}), stated.requestId)).turnId), /^[0-9a-f-]{36}$/u);
    assert.deepEqual(await kept(store, conversation), {submissions: 1, previews: 1, origins: 1, compactions: [],
      receipts: [{requestId: stated.requestId, command: stated.queue.command, preparing: first.inputId, revision: (current + 1n).toString()}],
      revision: (current + 1n).toString(), sql: []});
    // The input is claimed: the same input is not prepared again, by another request — the queue answers that it is busy, at the queue's new revision.
    current += 1n;
    {
      const again = preview(randomUUID(), first);
      await refused(write('insertSubmission', submission({identity: MANUSCRIPT, conversationId: conversation, requestId: again.requestId, ...part(again), host: again.host}), again.requestId), 'unavailable', 'queue-prepare', 'queue_refused', again.requestId, 'Busy');
      // The revision a request expects is the queue's: one it does not have is its conflict.
      const stale = preview(randomUUID(), first, current + 7n);
      await refused(write('insertSubmission', submission({identity: MANUSCRIPT, conversationId: conversation, requestId: stale.requestId, ...part(stale), host: stale.host}), stale.requestId), 'conflict', 'queue-prepare', 'queue_refused', stale.requestId, 'Conflict');
    }
    // The receipt is written under the family's identity: the queue's own, not the ordinary preparation's.
    const settled = json(await write('recordReceipt', {operationId: stated.requestId, family: stated.family, version: stated.version, fingerprint: stated.fingerprint, phase: 'sample-prepare'}, randomUUID()));
    assert.deepEqual(settled, {epoch, sqlFence: '0'});
    assert.deepEqual((await kept(store, conversation)).sql, ['agent.queue.preview.prepare']);

    // 4. A queued compaction states the revisions it expects — of the queue and of the conversation — and is admitted with no earlier preparation of its input to name.
    const later = await bound(), compact = await queued(later, '/compact');
    const compaction = (requestId: string, expected: bigint, previousRequestId: string | null = null) => {
      const frozen = prepareCommand({conversationId: later, manuscriptId: RESOURCE, inputId: compact.inputId, requestId, expectedQueueRevision: compact.revision, expectedRevision: expected, previousRequestId, requestJson: {}});
      const identity = prepareReceiptIdentity(requestId, frozen);
      return {requestId, family: identity.kind, version: identity.version, fingerprint: Buffer.from(identity.fingerprint).toString('hex'),
        queue: {inputId: compact.inputId, expectedQueueRevision: compact.revision.toString(), command: frozen, expectedRevision: expected.toString(), previousRequestId}};
    };
    const COMPACT_HOST = hostOf('/compact');
    {
      const stated = compaction(randomUUID(), 0n);
      // The request must be the compaction's: the host's part with another text is the domain's invalid answer.
      await refused(write('insertSubmission', submission({identity: MANUSCRIPT, conversationId: later, requestId: stated.requestId, ...part(stated)}), stated.requestId), 'invalid', 'queue-prepare', 'queue_refused', stated.requestId, 'InvalidInput');
      // A revision the conversation does not have is the queue's conflict, before anything is written.
      const stale = compaction(randomUUID(), 3n);
      await refused(write('insertSubmission', submission({identity: MANUSCRIPT, conversationId: later, requestId: stale.requestId, host: COMPACT_HOST, ...part(stale)}), stale.requestId), 'conflict', 'queue-prepare', 'queue_refused', stale.requestId, 'Conflict');
      // A compaction names an earlier preparation of its input, or none; one it cannot name is refused.
      const named = compaction(randomUUID(), 0n, randomUUID());
      await refused(write('insertSubmission', submission({identity: MANUSCRIPT, conversationId: later, requestId: named.requestId, host: COMPACT_HOST, ...part(named)}), named.requestId), 'conflict', 'queue-prepare', 'queue_refused', named.requestId, 'Conflict');
      // A previous request is the identifier of one, or none.
      await malformed(write('insertSubmission', submission({identity: MANUSCRIPT, conversationId: later, requestId: stated.requestId, family: stated.family, version: 1, fingerprint: stated.fingerprint,
        queue: {...stated.queue, previousRequestId: 0}}), randomUUID()));
      assert.deepEqual(await kept(store, later), {submissions: 0, previews: 0, origins: 0, receipts: [], compactions: [], revision: compact.revision.toString(), sql: []});
    }
    const compacted = compaction(randomUUID(), 0n);
    assert.match(String(json(await write('insertSubmission', submission({identity: MANUSCRIPT, conversationId: later, requestId: compacted.requestId, host: COMPACT_HOST, ...part(compacted)}), compacted.requestId)).turnId), /^[0-9a-f-]{36}$/u);
    // The same records as a preview's, with the revision of the compaction frozen beside them.
    assert.deepEqual(await kept(store, later), {submissions: 1, previews: 1, origins: 1, compactions: [[compacted.requestId, '0']],
      receipts: [{requestId: compacted.requestId, command: compacted.queue.command, preparing: compact.inputId, revision: (compact.revision + 1n).toString()}],
      revision: (compact.revision + 1n).toString(), sql: []});
    json(await write('recordReceipt', {operationId: compacted.requestId, family: compacted.family, version: compacted.version, fingerprint: compacted.fingerprint, phase: 'sample-prepare'}, randomUUID()));
    assert.deepEqual((await kept(store, later)).sql, ['agent.queue.compaction.prepare']);

    // 5. The same after a cold reopen.
    const before = [await kept(store, conversation), await kept(store, later)];
    await app.close();
    const again = await start(t, f, 15_000), restored = await composed(again);
    assert.deepEqual([await kept(restored, conversation), await kept(restored, later)], before);
    assert.deepEqual(json(await reads(again)('lookupPreparation', lookup({operationId: stated.requestId, conversationId: conversation, requestId: stated.requestId, family: stated.family, fingerprint: stated.fingerprint, text: 'Explain later'}))), {epoch, sqlFence: '0', receipt: true});
    assert.deepEqual(json(await reads(again)('lookupPreparation', lookup({operationId: compacted.requestId, conversationId: later, requestId: compacted.requestId, family: compacted.family, fingerprint: compacted.fingerprint, text: '/compact'}))), {epoch, sqlFence: '0', receipt: true});
  });

  test('a preparation resolves context mentions, accepts resolved mentions on lookup, and enforces retrieval access rules', async t => {
    const f = await fixture(t);
    await writePackage(join(f.packages, PROVIDER), PROVIDER, [], {
      agent: {submissionKinds: [{kind: 'note', instructions: 'Synthetic page assistant.\n\n', check: 'read_action', prepare: 'write_action', lookup: 'read_action'}]},
      participants: ['core.agent-sessions'], backend: BACKEND, statements: {}, operations: OPERATIONS,
    });
    const app = await start(t, f, 15_000), read = reads(app), write = writes(app);
    const resource = '10000000-0000-4000-8000-000000000c09';
    await app.core(`insert into agent_conversations (id, title) values ('${OWNED}', 'Synthetic conversation'), ('${OTHER}', 'Other conversation');`);
    await app.core(`insert into agent_conversation_bindings (conversation_id, resource_kind, resource_id) values ('${OWNED}', 'note', '${resource}'), ('${OTHER}', 'readingNote', 'item-2');`);
    await app.core(`insert into note_pages(id,title,created_at,updated_at) values ('${OWNED}','Synthetic note','now','now');`);

    const selectedNote = {kind: 'note' as const, resourceId: OWNED};
    const materialized = json(await read('materializeContext', {resourceId: resource, resources: [selectedNote], phase: 'sample-context'}));
    assert.equal(materialized.sources.length, 1);
    const rawMention = {
      type: 'mention',
      name: 'Synthetic note',
      target: {kind: 'file', sourceId: `context:${JSON.stringify(selectedNote)}`, resourceId: OWNED, sourceUrl: null},
    };
    const rawUserInput = [{type: 'text', text: TEXT, textElements: []}, rawMention];
    const resolved = json(await read('resolveMentions', {
      conversationId: OWNED, resourceId: resource, userInput: rawUserInput, context: materialized.sources, phase: 'sample-mentions',
    }));
    assert.equal(resolved.userInput.length, 2);
    assert.equal(resolved.userInput[1].target.sourceId, materialized.sources[0].sourceId);
    assert.equal(resolved.userInput[1].target.sourceUrl, `source://notes/${OWNED}`);

    // Cross-scope conversation and malformed payloads are rejected.
    await assert.rejects(() => read('resolveMentions', {
      conversationId: OTHER, resourceId: resource, userInput: rawUserInput, context: materialized.sources,
    }), code('plugin_participant_scope_denied'));
    await assert.rejects(() => read('resolveMentions', {
      conversationId: OWNED, resourceId: resource, userInput: 'bad', context: [],
    }), code('invalid_input'));

    // Settling the submission with resolved userInput and looking it up with the original `context:` mention succeeds.
    const reqId = randomUUID();
    const hostWithMention = decodeJsonValue(SubmissionInputSerde.encode({
      remoteCompactionV2: null, userInput: [], skillInstructions: [], text: TEXT,
      model: {providerId: 'sample', modelId: 'synthetic', revision: null}, reasoningEffort: null, serviceTier: null,
      context: [], instructions: [], instructionConfigs: [], skills: [],
    } as SubmissionInput));
    await write('insertSubmission', {
      conversationId: OWNED, requestId: reqId, host: hostWithMention, userInput: resolved.userInput,
      context: materialized.sources, images: [], identity: {...IDENTITY, resourceId: resource}, phase: 'sample-prepare',
    }, reqId);
    const mentionReceipt = {operationId: reqId, family: FAMILY, version: 1, fingerprint: 'c'.repeat(64)};
    await write('recordReceipt', {...mentionReceipt, phase: 'sample-prepare'}, randomUUID());
    const looked = json(await read('lookupPreparation', {
      ...mentionReceipt, conversationId: OWNED, requestId: reqId, expectedEpoch: null, text: TEXT, userInput: rawUserInput, phase: 'sample-lookup',
    }));
    assert.equal(looked.receipt, true);

    // `consumeRetrieval` is write-only, validates anchorKey, checks conversation scope, and conflicts without a trace source.
    await assert.rejects(() => read('consumeRetrieval', {
      conversationId: OWNED, resourceId: resource, anchorKey: 'scopeId', traceId: 'trace-1', query: 'find evidence',
    }), code('plugin_participant_read_only'));
    await assert.rejects(() => write('consumeRetrieval', {
      conversationId: OWNED, resourceId: resource, anchorKey: 'bad-key!', traceId: 'trace-1', query: 'find evidence',
    }, randomUUID()), code('invalid_input'));
    await assert.rejects(() => write('consumeRetrieval', {
      conversationId: OTHER, resourceId: resource, anchorKey: 'scopeId', traceId: 'trace-1', query: 'find evidence',
    }, randomUUID()), code('plugin_participant_scope_denied'));
    await assert.rejects(() => write('consumeRetrieval', {
      conversationId: OWNED, resourceId: resource, anchorKey: 'scopeId', traceId: 'trace-1', query: 'find evidence',
    }, randomUUID()), code('conflict'));
  });
