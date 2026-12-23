// Run after core runtime build with node --no-experimental-strip-types --test.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ConversationId } from '@research-assistant/agent-core/conversation';
import { AgentEvent, encodeAgentEvent } from '@research-assistant/agent-core/protocol';
import {
  applyAgentEvents,
  createAgentConversationProjection,
  decodeAgentEvent as decodeSdkAgentEvent,
  decodeAgentHistoryWindowResponse,
  prependAgentHistoryWindow,
  projectionFromAgentHistoryWindow,
} from '@research-assistant/core/agent';
import { ContextCatalogSource } from '../../src/agent/context-catalog.mts';
import { agentReadHistoryWindow, type SerializedAgentTurnProjection } from '../../src/agent/history-window.mts';
import { AgentSessionService } from '../../src/agent/service.mts';
import { agentOpenSession, readPage, SessionCommandError } from '../../src/agent/session-commands.mts';
import { decodeCommandArguments } from '../../src/app/command-arguments.mts';
import { encodeCoreCommandResult } from '../../src/app/command-results.mts';
import { commandExecutors } from '../../src/app/commands/execution.mts';
import { openNoteProjectionRuntime } from '../../src/notes/catalog/node-runtime.mts';
import { RuntimeEvents } from '../../src/runtime-events.mts';
import { AppStore } from '../../src/storage/index.mts';
import { AppStorePorts } from '../../src/storage/ports.mts';

async function createServiceFixture(t: test.TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'ra-history-window-'));
  const noteProjectionRuntime = await openNoteProjectionRuntime();
  const store = await AppStore.openWithPaths(
    {
      dataDirectory: join(dir, 'data'),
      agentConfigurationDirectory: join(dir, 'config'),
    },
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), {
      contextCatalogSource: new ContextCatalogSource(),
      noteProjectionRuntime,
    }),
  );
  const service = await AgentSessionService.fromAppStore(store);
  t.after(async () => {
    await service.shutdown();
    await store.sharedAgentConnection().close();
    noteProjectionRuntime.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { store, service };
}

function normalizeFullProjectionTurn(
  turnId: string,
  projection: ReturnType<typeof createAgentConversationProjection>,
): SerializedAgentTurnProjection {
  const turn = projection.turns.get(turnId)!;
  const items: Record<string, unknown> = {};
  for (const [id, item] of turn.items) {
    items[id] = {
      kind: item.kind,
      ...(item.createdSeq !== undefined ? { createdSeq: item.createdSeq } : {}),
      ...(item.createdAtMs !== undefined ? { createdAtMs: item.createdAtMs } : {}),
      ...(item.phase !== undefined ? { phase: item.phase } : {}),
      ...(item.nativePhase !== undefined ? { nativePhase: item.nativePhase } : {}),
      ...(item.source !== undefined ? { source: item.source } : {}),
      ...(item.attemptId !== undefined ? { attemptId: item.attemptId } : {}),
      ...(item.accepted !== undefined ? { accepted: item.accepted } : {}),
      text: item.text,
      ...(item.reasoningSummaryDraft !== undefined
        ? { reasoningSummaryDraft: Object.fromEntries(item.reasoningSummaryDraft) }
        : {}),
      completed: item.completed,
      interrupted: item.interrupted,
    };
  }
  const attempts: Record<string, unknown> = {};
  for (const [id, attempt] of turn.attempts) {
    attempts[id] = {
      ...(attempt.interleavedToolResults !== undefined ? { interleavedToolResults: attempt.interleavedToolResults } : {}),
      ...(attempt.hasOutput !== undefined ? { hasOutput: attempt.hasOutput } : {}),
      ...(attempt.failedSeq !== undefined ? { failedSeq: attempt.failedSeq } : {}),
      requestedModel: attempt.requestedModel,
      actualModel: attempt.actualModel,
      responseId: attempt.responseId,
      outcome: attempt.outcome,
      inputTokens: attempt.inputTokens,
      outputTokens: attempt.outputTokens,
      error: attempt.error,
      retryable: attempt.retryable,
      failureCategory: attempt.failureCategory,
    };
  }
  return {
    turnId,
    ...(turn.failure !== undefined ? { failure: turn.failure } : {}),
    ...(turn.taskKind !== undefined ? { taskKind: turn.taskKind } : {}),
    contextSnapshotId: turn.contextSnapshotId,
    model: turn.model,
    ...(turn.startedAtMs !== undefined ? { startedAtMs: turn.startedAtMs } : {}),
    ...(turn.finishedAtMs !== undefined ? { finishedAtMs: turn.finishedAtMs } : {}),
    phase: turn.phase,
    outcome: turn.outcome,
    itemOrder: [...turn.itemOrder],
    ...(turn.orderedOutputItems !== undefined && turn.orderedOutputItems.size > 0
      ? { orderedOutputItems: [...turn.orderedOutputItems] }
      : {}),
    items: items as SerializedAgentTurnProjection['items'],
    ...(turn.pendingToolReceipts !== undefined && turn.pendingToolReceipts.size > 0
      ? { pendingToolReceipts: [...turn.pendingToolReceipts] }
      : {}),
    ...(turn.childCreationIntents !== undefined && turn.childCreationIntents.size > 0
      ? { childCreationIntents: Object.fromEntries(turn.childCreationIntents) }
      : {}),
    attemptOrder: [...turn.attemptOrder],
    attempts: attempts as SerializedAgentTurnProjection['attempts'],
    inputTokens: turn.inputTokens,
    outputTokens: turn.outputTokens,
  };
}

test('agent_read_history_window matches full readPage replay field-for-field across streaming, retries, tools, reasoning, and rollback', async t => {
  const { service } = await createServiceFixture(t);
  const convId = randomUUID() as ConversationId;
  const model = { providerId: 'openai', modelId: 'gpt-5.4', revision: null };
  await service.create(convId);

  // Turn 1: userMessage + retryable failure + second attempt + reasoning + streamed assistant + toolCall/result + completed.
  const turn1 = randomUUID();
  const user1 = randomUUID();
  const attempt1Fail = randomUUID();
  const attempt1Ok = randomUUID();
  const reasoning1 = randomUUID();
  const assistant1 = randomUUID();
  const toolCallItem1 = randomUUID();
  const toolResultItem1 = randomUUID();
  const callId1 = randomUUID();
  await service.commitPayloads(convId, randomUUID(), [
    { type: 'turnStarted', turnId: turn1, contextSnapshotId: randomUUID(), model, taskKind: 'regular' },
    { type: 'itemStarted', turnId: turn1, itemId: user1, kind: { type: 'userMessage' } },
    { type: 'textDelta', turnId: turn1, itemId: user1, text: 'Hello ' },
    { type: 'textDelta', turnId: turn1, itemId: user1, text: 'world' },
    { type: 'itemCompleted', turnId: turn1, itemId: user1 },
    { type: 'phaseChanged', turnId: turn1, phase: 'runningModel' },
    { type: 'modelRequestStarted', turnId: turn1, attemptId: attempt1Fail, model },
    {
      type: 'modelRequestFailed',
      turnId: turn1,
      attemptId: attempt1Fail,
      error: 'transient 503',
      retryable: true,
      category: 'providerTemporaryUnavailable',
    },
    { type: 'modelRequestStarted', turnId: turn1, attemptId: attempt1Ok, model },
    {
      type: 'modelResponseStarted',
      turnId: turn1,
      attemptId: attempt1Ok,
      responseId: 'resp-1',
      model,
    },
    { type: 'itemStarted', turnId: turn1, itemId: reasoning1, kind: { type: 'reasoningSummary', parts: [] } },
    { type: 'reasoningSummaryDelta', turnId: turn1, itemId: reasoning1, summaryIndex: '0', text: 'Thinking step 1.' },
    {
      type: 'itemAccepted',
      turnId: turn1,
      itemId: reasoning1,
      kind: { type: 'reasoningSummary', parts: [{ index: '0', startByte: 0n, lenByte: BigInt(Buffer.byteLength('Thinking step 1.', 'utf8')) }] },
      text: 'Thinking step 1.',
      phase: null,
      source: { attemptId: attempt1Ok, ordinal: 0, providerItemId: null, providerDataJson: null },
    },
    { type: 'itemStarted', turnId: turn1, itemId: assistant1, kind: { type: 'assistantMessage' } },
    { type: 'textDelta', turnId: turn1, itemId: assistant1, text: 'Part A - ' },
    { type: 'textDelta', turnId: turn1, itemId: assistant1, text: 'Part B.' },
    { type: 'itemCompleted', turnId: turn1, itemId: assistant1 },
    {
      type: 'itemStarted',
      turnId: turn1,
      itemId: toolCallItem1,
      kind: { type: 'toolCall', callId: callId1, name: 'read_note', providerCallId: null, namespace: null },
    },
    { type: 'textDelta', turnId: turn1, itemId: toolCallItem1, text: '{"id":"n1"}' },
    { type: 'itemCompleted', turnId: turn1, itemId: toolCallItem1 },
    {
      type: 'modelRequestFinished',
      turnId: turn1,
      attemptId: attempt1Ok,
      inputTokens: 120n,
      outputTokens: 45n,
    },
    { type: 'phaseChanged', turnId: turn1, phase: 'runningTools' },
    { type: 'toolReceiptPending', turnId: turn1, callId: callId1 },
    {
      type: 'itemStarted',
      turnId: turn1,
      itemId: toolResultItem1,
      kind: { type: 'toolResult', callId: callId1, isError: false },
    },
    { type: 'textDelta', turnId: turn1, itemId: toolResultItem1, text: 'note body' },
    { type: 'itemCompleted', turnId: turn1, itemId: toolResultItem1 },
    { type: 'toolReceiptConfirmed', turnId: turn1, callId: callId1 },
    { type: 'turnFinished', turnId: turn1, outcome: 'completed' },
  ]);

  // Turn 2: will be rolled back.
  const turn2 = randomUUID();
  const user2 = randomUUID();
  const assistant2 = randomUUID();
  await service.commitPayloads(convId, randomUUID(), [
    { type: 'turnStarted', turnId: turn2, contextSnapshotId: randomUUID(), model, taskKind: 'regular' },
    { type: 'itemStarted', turnId: turn2, itemId: user2, kind: { type: 'userMessage' } },
    { type: 'textDelta', turnId: turn2, itemId: user2, text: 'Mistake turn' },
    { type: 'itemCompleted', turnId: turn2, itemId: user2 },
    { type: 'phaseChanged', turnId: turn2, phase: 'runningModel' },
    { type: 'itemStarted', turnId: turn2, itemId: assistant2, kind: { type: 'assistantMessage' } },
    { type: 'textDelta', turnId: turn2, itemId: assistant2, text: 'Wrong answer' },
    { type: 'itemCompleted', turnId: turn2, itemId: assistant2 },
    { type: 'turnFinished', turnId: turn2, outcome: 'completed' },
  ]);

  // Roll back Turn 2.
  await service.commitPayload(convId, randomUUID(), {
    type: 'conversationRolledBack',
    turnId: turn2,
    userTurns: 1,
  });

  // Turn 3 & Turn 4 after rollback.
  const turn3 = randomUUID();
  const user3 = randomUUID();
  const assistant3 = randomUUID();
  await service.commitPayloads(convId, randomUUID(), [
    { type: 'turnStarted', turnId: turn3, contextSnapshotId: randomUUID(), model, taskKind: 'regular' },
    { type: 'itemStarted', turnId: turn3, itemId: user3, kind: { type: 'userMessage' } },
    { type: 'textDelta', turnId: turn3, itemId: user3, text: 'Retry question' },
    { type: 'itemCompleted', turnId: turn3, itemId: user3 },
    { type: 'phaseChanged', turnId: turn3, phase: 'runningModel' },
    { type: 'itemStarted', turnId: turn3, itemId: assistant3, kind: { type: 'assistantMessage' } },
    { type: 'textDelta', turnId: turn3, itemId: assistant3, text: 'Recovered answer 3' },
    { type: 'itemCompleted', turnId: turn3, itemId: assistant3 },
    { type: 'turnFinished', turnId: turn3, outcome: 'completed' },
  ]);

  const turn4 = randomUUID();
  const user4 = randomUUID();
  const assistant4 = randomUUID();
  await service.commitPayloads(convId, randomUUID(), [
    { type: 'turnStarted', turnId: turn4, contextSnapshotId: randomUUID(), model, taskKind: 'regular' },
    { type: 'itemStarted', turnId: turn4, itemId: user4, kind: { type: 'userMessage' } },
    { type: 'textDelta', turnId: turn4, itemId: user4, text: 'Follow-up' },
    { type: 'itemCompleted', turnId: turn4, itemId: user4 },
    { type: 'phaseChanged', turnId: turn4, phase: 'runningModel' },
    { type: 'itemStarted', turnId: turn4, itemId: assistant4, kind: { type: 'assistantMessage' } },
    { type: 'textDelta', turnId: turn4, itemId: assistant4, text: 'Answer 4' },
    { type: 'itemCompleted', turnId: turn4, itemId: assistant4 },
    { type: 'turnFinished', turnId: turn4, outcome: 'completed' },
  ]);

  // (A) Authoritative full replay via readPage -> applyAgentEvents.
  const allSdkEvents: Array<ReturnType<typeof decodeSdkAgentEvent>> = [];
  let afterSeq = 0n;
  let snapshotId: string | null = null;
  for (;;) {
    const page = await readPage(service, { conversationId: convId, afterSeq, limit: 500, snapshotId });
    snapshotId = page.snapshotId;
    for (const raw of page.events) {
      allSdkEvents.push(decodeSdkAgentEvent(JSON.parse(JSON.stringify(raw, (_k, v) => (typeof v === 'bigint' ? Number(v) : v)))));
    }
    if (page.nextAfterSeq === null) break;
    afterSeq = page.nextAfterSeq;
  }
  const fullProjection = applyAgentEvents(createAgentConversationProjection(convId), allSdkEvents);
  assert.deepEqual(fullProjection.turnOrder, [turn1, turn3, turn4]);

  // (B) Tail window (2 turns) + earlier page (beforeTurnIndex = 1, limitTurns = 2).
  const tailWindow = await agentReadHistoryWindow(service, {
    conversationId: convId,
    limitTurns: 2,
  });
  assert.equal(tailWindow.schemaVersion, 1);
  assert.equal(tailWindow.totalTurns, 3);
  assert.equal(tailWindow.startTurnIndex, 1);
  assert.equal(tailWindow.endTurnIndex, 3);
  assert.equal(tailWindow.hasEarlierTurns, true);
  assert.equal(tailWindow.activeTurn, null);
  assert.equal(tailWindow.watermark, fullProjection.seq);
  assert.deepEqual(tailWindow.rolledBackTurnIds, [turn2]);
  assert.deepEqual(new Set(tailWindow.rolledBackItemIds), new Set([user2, assistant2]));

  // Verify Core command table codec & executor registration.
  const decodedArgs = decodeCommandArguments(
    'agent_read_history_window',
    Buffer.from(JSON.stringify({ request: { conversationId: convId, limitTurns: 2 } })),
  );
  assert.equal(decodedArgs.request.conversationId, convId);
  assert.equal(typeof commandExecutors.agent_read_history_window, 'function');
  const encodedResult = encodeCoreCommandResult('agent_read_history_window', tailWindow);
  assert.ok(encodedResult.bytes.byteLength > 0);
  // End-to-end Core wire -> SDK strict decoder + prepend merge check.
  const sdkTail = decodeAgentHistoryWindowResponse(JSON.parse(Buffer.from(encodedResult.bytes).toString('utf8')));

  const earlierWindow = await agentReadHistoryWindow(service, {
    conversationId: convId,
    beforeTurnIndex: tailWindow.startTurnIndex,
    limitTurns: 2,
    expectedEpoch: tailWindow.epoch,
  });
  assert.equal(earlierWindow.startTurnIndex, 0);
  assert.equal(earlierWindow.endTurnIndex, 1);
  assert.equal(earlierWindow.hasEarlierTurns, false);

  const sdkEarlier = decodeAgentHistoryWindowResponse(
    JSON.parse(Buffer.from(encodeCoreCommandResult('agent_read_history_window', earlierWindow).bytes).toString('utf8')),
  );
  const hydratedMerged = prependAgentHistoryWindow(projectionFromAgentHistoryWindow(sdkTail), sdkEarlier);
  assert.deepEqual(hydratedMerged.turnOrder, fullProjection.turnOrder);
  assert.equal(hydratedMerged.seq, fullProjection.seq);
  assert.equal(hydratedMerged.historyWindow?.hasEarlierTurns, false);

  const mergedTurns = [...earlierWindow.turns, ...tailWindow.turns];
  assert.equal(mergedTurns.length, 3);
  for (let i = 0; i < fullProjection.turnOrder.length; i++) {
    const expectedTurnId: string = fullProjection.turnOrder[i]!;
    const expected = normalizeFullProjectionTurn(expectedTurnId, fullProjection);
    assert.deepEqual(mergedTurns[i], expected, `turn ${i} (${expectedTurnId}) must match full replay field-for-field`);
  }

  // (C) targetTurnId and targetItemId expand window back seamlessly without gaps.
  const jumpByTurn = await agentReadHistoryWindow(service, {
    conversationId: convId,
    limitTurns: 1,
    targetTurnId: turn1,
  });
  assert.equal(jumpByTurn.startTurnIndex, 0);
  assert.equal(jumpByTurn.endTurnIndex, 3);
  assert.equal(jumpByTurn.turns.length, 3);

  const jumpByItem = await agentReadHistoryWindow(service, {
    conversationId: convId,
    limitTurns: 1,
    targetItemId: assistant1,
  });
  assert.equal(jumpByItem.startTurnIndex, 0);
  assert.equal(jumpByItem.endTurnIndex, 3);
  assert.equal(jumpByItem.turns.length, 3);

  // (D) Invalid expectedEpoch or out-of-range beforeTurnIndex throws HistorySnapshotExpired.
  await assert.rejects(
    () =>
      agentReadHistoryWindow(service, {
        conversationId: convId,
        expectedEpoch: randomUUID(),
      }),
    (err: unknown) => err instanceof SessionCommandError && err.kind === 'HistorySnapshotExpired',
  );
  await assert.rejects(
    () =>
      agentReadHistoryWindow(service, {
        conversationId: convId,
        beforeTurnIndex: 99,
      }),
    (err: unknown) => err instanceof SessionCommandError && err.kind === 'HistorySnapshotExpired',
  );
});

test('20,000+ event long conversation cold openWatermark (O(1)) + tail agent_read_history_window completes rapidly and accurately', async t => {
  const { store, service } = await createServiceFixture(t);
  const convId = randomUUID() as ConversationId;
  const model = { providerId: 'openai', modelId: 'gpt-5.4', revision: null };
  const turnCount = 20;
  const deltasPerTurn = 1000;
  const requestId = randomUUID();

  // Seed 20 turns x (turnStarted + user item + phaseChanged + assistant item + 1000 storedTextSlice + itemCompleted + turnFinished) = 20,160 events.
  let ordinal = 0;
  const expectedBodies: string[] = [];
  {
    await using guard = await store.connection();
    const db = guard.raw;
    await db.exec('BEGIN IMMEDIATE');
    try {
      await db.run(
        'INSERT INTO agent_conversations(id, title, archived, durable_count) VALUES (?1, ?2, 0, 0)',
        [convId, 'Long 20k Conversation'],
      );
      const pendingRecords: Array<readonly [string, number, string]> = [];
      const flushRecords = async () => {
        const BATCH = 250;
        for (let i = 0; i < pendingRecords.length; i += BATCH) {
          const chunk = pendingRecords.slice(i, i + BATCH);
          const placeholders: string[] = [];
          const params: unknown[] = [];
          for (const [cid, ord, payload] of chunk) {
            const base = params.length;
            placeholders.push(`(?${base + 1}, ?${base + 2}, 1, ?${base + 3})`);
            params.push(cid, ord, payload);
          }
          await db.run(
            `INSERT INTO agent_journal_records(conversation_id, ordinal, schema_version, payload_json) VALUES ${placeholders.join(', ')}`,
            params,
          );
        }
        pendingRecords.length = 0;
      };

      const pushEvent = (payload: Parameters<typeof AgentEvent.new>[4]) => {
        const seq = BigInt(ordinal + 1);
        const event = AgentEvent.new(convId, seq, 1700000000000n + seq, requestId, payload);
        pendingRecords.push([convId, ordinal, Buffer.from(encodeAgentEvent(event)).toString('utf8')]);
        ordinal++;
      };

      for (let tIdx = 0; tIdx < turnCount; tIdx++) {
        const turnId: string = randomUUID();
        const userId: string = randomUUID();
        const assistantId: string = randomUUID();
        pushEvent({ type: 'turnStarted', turnId, contextSnapshotId: randomUUID(), model, taskKind: 'regular' });
        pushEvent({ type: 'itemStarted', turnId, itemId: userId, kind: { type: 'userMessage' } });
        pushEvent({ type: 'textDelta', turnId, itemId: userId, text: `Question ${tIdx}` });
        pushEvent({ type: 'itemCompleted', turnId, itemId: userId });
        pushEvent({ type: 'phaseChanged', turnId, phase: 'runningModel' });

        const startOrd = ordinal;
        pushEvent({ type: 'itemStarted', turnId, itemId: assistantId, kind: { type: 'assistantMessage' } });
        const chunks: string[] = [];
        let byteOffset = 0;
        for (let d = 0; d < deltasPerTurn; d++) {
          const chunkText = `t${tIdx}-c${d} `;
          const chunkBytes = Buffer.byteLength(chunkText, 'utf8');
          chunks.push(chunkText);
          const seq = BigInt(ordinal + 1);
          const storedSliceJson = JSON.stringify({
            schemaVersion: 1,
            conversationId: convId,
            seq: Number(seq),
            timestampMs: Number(1700000000000n + seq),
            requestId,
            payload: {
              type: 'storedTextSlice',
              turnId,
              itemId: assistantId,
              byteOffset,
              byteLength: chunkBytes,
            },
          });
          pendingRecords.push([convId, ordinal, storedSliceJson]);
          ordinal++;
          byteOffset += chunkBytes;
        }
        const fullBody = chunks.join('');
        expectedBodies.push(fullBody);
        const lastOrd = ordinal;
        pushEvent({ type: 'itemCompleted', turnId, itemId: assistantId });
        pushEvent({ type: 'turnFinished', turnId, outcome: 'completed' });
        await flushRecords();
        await db.run(
          `INSERT OR REPLACE INTO agent_messages(conversation_id, item_id, turn_id, role, start_ordinal, last_ordinal, completed, body)
           VALUES (?1, ?2, ?3, 'assistantMessage', ?4, ?5, 1, ?6)`,
          [convId, assistantId, turnId, startOrd, lastOrd, fullBody],
        );
      }
      await db.run('UPDATE agent_conversations SET durable_count = ?2 WHERE id = ?1', [convId, ordinal]);
      await db.exec('COMMIT');
    } catch (cause) {
      if (db.inTransaction) await db.exec('ROLLBACK');
      throw cause;
    }
  }

  assert.ok(ordinal > 20_000, `expected >20,000 events, seeded ${ordinal}`);

  const startedAt = performance.now();
  const opened = await agentOpenSession(service, { conversationId: convId });
  const afterOpenMs = performance.now() - startedAt;
  assert.equal(opened.watermark, BigInt(ordinal));
  // O(1) fast cold open must NOT hydrate a full DurableConversation in memory.
  assert.equal(service.sessions.get(convId)?.owner.value ?? null, null);

  const tail = await agentReadHistoryWindow(service, {
    conversationId: convId,
    limitTurns: 12,
  });
  const totalElapsedMs = performance.now() - startedAt;

  assert.equal(tail.totalTurns, turnCount);
  assert.equal(tail.startTurnIndex, 8);
  assert.equal(tail.endTurnIndex, 20);
  assert.equal(tail.hasEarlierTurns, true);
  assert.equal(tail.turns.length, 12);
  // Verify every turn's compressed assistant message body matches the exact 1,000-chunk string.
  for (let i = 0; i < tail.turns.length; i++) {
    const turn = tail.turns[i]!;
    const assistantItem = Object.values(turn.items).find(item => item.kind.type === 'assistantMessage');
    assert.ok(assistantItem);
    assert.equal(assistantItem.text, expectedBodies[8 + i]);
    assert.equal(assistantItem.completed, true);
  }
  console.log(
    `[perf] ${ordinal}-event cold openWatermark (${afterOpenMs.toFixed(1)}ms) + 12-turn tail historyWindow: ${totalElapsedMs.toFixed(1)}ms`,
  );
  assert.ok(totalElapsedMs < 2_000, `20k-event cold open + tail window took ${totalElapsedMs.toFixed(1)}ms`);
});
