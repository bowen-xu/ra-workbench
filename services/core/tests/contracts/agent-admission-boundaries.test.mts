import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {test} from 'node:test';
import {ModelTransport, checkModelSignal, type ModelStreamEvent} from '@research-assistant/agent-core/model';
import {OwnedToolRegistration} from '@research-assistant/agent-core/tool-registry';
import {CatalogError} from '@research-assistant/agent-core/conversation';
import {fixture, conversation} from './context-prepare-replay-fixture.mts';
import {NoteContextError} from '../../src/notes/agent-context.mts';
import {createPageWithPaperIn} from '../../src/notes/index.mts';
import {AgentModelResolver, PreparedAgentModel} from '../../src/ai/agent-configuration.mts';
import {JsonCredentialStore, ProviderSecret} from '../../src/ai/credential.mts';
import * as submission from '../../src/agent/note-submission.mts';
import * as start from '../../src/agent/note-start.mts';
import {Error as QueueError} from '../../src/agent/note-queue-admission.mts';
import {CommandError} from '../../src/agent/queue-contract.mts';
import {AuthorizationError} from '../../src/agent/repository/catalog.mts';
import {authorizationError} from '../../src/agent/rollback-commands.mts';
import {SqlImmediateFailure, SqlImmediateDiagnostic} from '../../src/data-interface/sql-immediate/types.mts';
import {AgentSessionService} from '../../src/agent/service.mts';
import {SqliteConversationStore} from '../../src/agent/repository/index.mts';
import {AgentExecution} from '../../src/agent/execution.mts';

test('note context, queue and rollback converters preserve finite categories and foreign exceptions', () => {
  for (const kind of ['InvalidInput', 'Conflict', 'Unavailable', 'Budget'] as const) assert.equal(submission.contextError(new NoteContextError(kind)).kind, kind);
  const queue = new CommandError('Invalid');
  const converted = start.Error.fromQueue(new QueueError('Queue', queue));
  assert.equal(converted.kind, 'Queue'); assert.equal(converted.original, queue);
  assert.equal(start.Error.fromQueue(new QueueError('ConfirmationMismatch')).kind, 'ConfirmationMismatch');
  assert.equal(start.Error.fromQueue(new QueueError('RecoveryRequired')).kind, 'RecoveryRequired');
  assert.equal(authorizationError(new AuthorizationError('Domain', new CatalogError('Conflict'))).kind, 'Conflict');
  const sql = new SqlImmediateFailure('Unavailable', SqlImmediateDiagnostic.forOperation(randomUUID(), undefined, 'authorization', 'unavailable'));
  assert.equal(authorizationError(new AuthorizationError('Data', sql)).original, sql);
  for (const foreign of [new Error('foreign'), Symbol('foreign'), null, {kind: 'Unavailable'}]) {
    for (const convert of [submission.contextError, start.Error.fromQueue, authorizationError]) assert.throws(() => convert(foreign), cause => cause === foreign);
  }
});

test('saved Note uses the original Runner once and replays its completed result after cold reopen', async t => {
  const f = await fixture(t), db = await f.store.connection();
  let page: string;
  try {
    page = await createPageWithPaperIn(db.raw, {title: 'Admission fixture', parentPageId: null, parentBlockPosition: null}, null, null);
    await db.raw.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'note',?2)", conversation, page);
  } finally {await db.close();}
  const identity = {providerId: 'deepseek', modelId: 'deepseek-v4-pro', revision: null};
  const models = AgentModelResolver.fromAppStore(f.store, JsonCredentialStore.fromPath(path.join(f.store.agentConfigurationDirectory(), 'unopened-synthetic-credentials.json')));
  t.mock.method(models, 'prepare', async () => new PreparedAgentModel(identity, null, null, 'https://example.invalid', 1000n, {kind: 'ApiKey', secret: new ProviderSecret('synthetic-unused-value')}));
  const requestId = randomUUID(), record = await submission.prepare(f.store, models, {conversationId: conversation, requestId,
    text: 'Read the synthetic note', userInput: [], context: {pageId: page, expectedRevision: 0n, blockId: null},
    retrieval: null, model: null, sessionConfig: null, turnConfig: null});
  assert.deepEqual(await submission.restore(f.store, {conversationId: conversation, requestId, pageId: page}), record);
  const sessions = new AgentSessionService(new SqliteConversationStore(f.store.sharedAgentConnection(), 'admission-boundary-fixture'));
  const selected = start.intoSelected({conversationId: conversation, requestId, pageId: page, contextSnapshotId: record.context_snapshot_id, model: identity, mode: 'deepSeekNonThinking'});
  let factoryCalls = 0;
  const handoff = t.mock.method(AgentExecution.prototype, 'startWithSteering', async function (this: AgentExecution) {
    assert.ok(this.hostTools instanceof OwnedToolRegistration);
    assert.ok(this.hostTools.borrowed());
    return {kind: 'AlreadyStarted' as const, turn_id: record.turn_id, outcome: null};
  });
  const admission = await start.startSelectedChecked(f.store, sessions, selected, null, null, async (_saved, profile) => {
    factoryCalls++;
    return new class extends ModelTransport {
      capabilities() {return profile.capabilities;}
      async start(): Promise<never> {throw new Error('initialization must not call a provider');}
    }();
  });
  assert.equal(factoryCalls, 1); assert.equal(handoff.mock.callCount(), 1);
  assert.ok(admission.kind === 'AlreadyStarted'); assert.equal(admission.turn_id, record.turn_id);
  handoff.mock.restore();
  let calls = 0;
  try {
    const started = await start.startSelectedChecked(f.store, sessions, selected, null, null, async (_saved, profile) => new class extends ModelTransport {
      capabilities() {return profile.capabilities;}
      async start(_request: unknown, signal?: AbortSignal) {
        checkModelSignal(signal); calls++;
        const events: ModelStreamEvent[] = [{kind: 'started', responseId: 'synthetic-response', actualModel: identity},
          {kind: 'textDelta', text: 'Synthetic saved Note response.'}, {kind: 'completed', reason: 'stop', endTurn: true}];
        return {async next(signal?: AbortSignal) {checkModelSignal(signal); return events.shift() ?? null;},
          async [Symbol.asyncDispose]() {events.length = 0;}};
      }
    }());
    assert.ok(started.kind === 'Started');
    assert.equal(await started.owned.task.wait(), 'Completed');
    assert.equal(calls, 1);
    const repeated = await start.startSelectedChecked(f.store, sessions, selected, null, null, async () => {throw new Error('replay must not prepare another transport');});
    assert.ok(repeated.kind === 'AlreadyStarted'); assert.equal(repeated.turn_id, record.turn_id);
    assert.equal(repeated.outcome, 'completed');
  } finally {await sessions.tasks().shutdown();}
  await f.reopen();
  const reopened = new AgentSessionService(new SqliteConversationStore(f.store.sharedAgentConnection(), 'admission-cold-reopen'));
  try {
    const restored = await start.startSelectedChecked(f.store, reopened, selected, null, null, async () => {throw new Error('cold replay must not prepare another transport');});
    assert.ok(restored.kind === 'AlreadyStarted'); assert.equal(restored.turn_id, record.turn_id); assert.equal(restored.outcome, 'completed');
    assert.deepEqual(await submission.restore(f.store, {conversationId: conversation, requestId, pageId: page}), record);
  } finally {await reopened.tasks().shutdown();}
});
