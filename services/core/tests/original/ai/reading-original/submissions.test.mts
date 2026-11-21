/** Original submissions/tests.rs owned lifecycle regression with real durable owners. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ConversationId} from '@research-assistant/agent-core/conversation';
import {AgentSessionService} from '../../../../src/agent/service.mts';
import {SqliteSubmissionStore} from '../../../../src/agent/repository/submissions.mts';
import {resolverForPreview, preparedForPreview} from '../../../../src/ai/agent-configuration/preview.mts';
import {callWithWorkflow} from '../../../../src/ai/paper-reading-shared-transport/submissions.mts';
import {CancellationSignal} from '../../../../src/ai/provider/cancellation.mts';
import {AiError} from '../../../../src/ai/error.mts';
import {store, trace, stages, prepare, Wire} from './submission-fixture.mts';

test('domain_hooks_finish_inside_the_original_owned_turn', async () => {
  for (const fail of [false, true]) {
    const root = await mkdtemp(join(tmpdir(), 'domain-hooks-original-'));
    try {
      await using fixture = await store(root);
      const app = fixture.app, sessions = await AgentSessionService.fromAppStore(app), conversation = randomUUID(), id = ConversationId.fromUuid(conversation);
      await sessions.create(id); const request = randomUUID(), model = {providerId: 'openai', modelId: 'gpt-5.6-terra', revision: 'synthetic-wire-v1'};
      const submissions = new SqliteSubmissionStore(app.sharedAgentConnection());
      const record = await submissions.put(conversation, request, {text: fail ? 'fail' : 'success', model: structuredClone(model), userInput: [], skillInstructions: [],
        context: [], instructions: [], instructionConfigs: [], skills: [], reasoningEffort: null, serviceTier: null, remoteCompactionV2: null});
      const wire = new Wire(app, sessions, id, record.turn_id);
      const resolver = resolverForPreview(app, (host, selection) => {
        assert.equal(host, 'Reading'); assert.equal(selection, null);
        return preparedForPreview(structuredClone(model), null, null, {vision: false, tools: true, parallelTools: false, reasoningEfforts: []}, wire, '00000000-0000-0000-0000-0000000a11ce');
      });
      const prepared = await resolver.prepare('Reading', null), workflow = prepare(app, conversation, request, record.input);
      const transportSubmissions = new SqliteSubmissionStore(app.sharedAgentConnection());
      let result: {ok: true; value: Awaited<ReturnType<typeof callWithWorkflow>>} | {ok: false; error: unknown};
      try {
        result = {ok: true, value: await callWithWorkflow(app, sessions, prepared, {auditText: 'synthetic frozen question', systemText: null,
          messages: [{role: 'user', text: 'synthetic frozen question', images: []}]}, conversation, request, new CancellationSignal(), transportSubmissions, workflow)};
      } catch (error) {result = {ok: false, error};}
      trace(app, 'returned-after-wait'); assert.deepEqual(stages(app), ['prepare', 'decorate', 'model', 'complete', 'returned-after-wait']);
      if (fail) {
        assert.equal(result.ok, false); assert.ok(!result.ok && result.error instanceof AiError);
        assert.equal(result.error.kind, 'InvalidInput'); assert.equal(result.error.detail, 'synthetic completion receipt rejected');
      } else {assert.equal(result.ok, true); assert.ok(result.ok); assert.equal(result.value.content, 'synthetic domain receipt');}
      const receipt = wire.receipt; assert.ok(receipt); assert.equal(receipt.turnId(), record.turn_id); assert.equal(receipt.isFinished(), true);
      assert.equal(await receipt.wait(), fail ? 'Failed' : 'Completed'); assert.equal(sessions.tasks().hasActive(id), false);
      const history = await sessions.readSince(id, 0n, 100);
      assert.equal(history.items.filter(event => event.payload().type === 'turnStarted').length, 1);
      // The model durably completed before the domain receipt. Receipt rejection
      // must fail the same owned task without replaying its finished model turn.
      assert.equal(history.items.filter(event => {const value = event.payload(); return value.type === 'turnFinished' && value.turnId === record.turn_id && value.outcome === 'completed';}).length, 1);
      assert.ok(history.items.some(event => {const value = event.payload(); return value.type === 'textDelta' && value.text === 'synthetic model answer';}));
      assert.deepEqual((await submissions.get(conversation, request)).input, record.input);
    } finally {await rm(root, {recursive: true, force: true});}
  }
});
