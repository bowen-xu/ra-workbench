// Run after core runtime build with node --no-experimental-strip-types --test.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { HistoryQuery, type ConversationId } from '@research-assistant/agent-core/conversation';
import { AgentEvent, encodeAgentEvent } from '@research-assistant/agent-core/protocol';
import { AppStore } from '../../src/storage/index.mts';
import { AppStorePorts } from '../../src/storage/ports.mts';
import { RuntimeEvents } from '../../src/runtime-events.mts';
import { openNoteProjectionRuntime } from '../../src/notes/catalog/node-runtime.mts';
import { ContextCatalogSource } from '../../src/agent/context-catalog.mts';
import { AgentSessionService, MAX_OPEN_SESSIONS } from '../../src/agent/service.mts';
import { agentOpenSession, HistoryResponseSerde, readPage } from '../../src/agent/session-commands.mts';
import { capture, HistorySnapshotError } from '../../src/agent/service/history-snapshot.mts';
import { agentReadConversationBootstrap, ConversationBootstrapSerde } from '../../src/agent/conversation-bootstrap.mts';
import { decodeCommandArguments } from '../../src/app/command-arguments.mts';
import { encodeCoreCommandResult } from '../../src/app/command-results.mts';
import { commandExecutors } from '../../src/app/commands/execution.mts';
import {
  activateConversationGoal,
  agentGetConversationGoal,
  agentGetConversationGoalPolicy,
  agentListConversationGoalHistory,
  agentSetConversationGoalPolicy,
  updateConversationGoalByModel,
} from '../../src/agent/goal-state.mts';
import { agentGetWebAccessPolicy, agentSetConversationWebAccess } from '../../src/agent/web-access-policy.mts';
import * as subtaskCommands from '../../src/agent/subtask-commands.mts';
import { agentPluginToolsPending } from '../../src/agent/plugin-tool-approvals.mts';
import { systemDocumentsPending } from '../../src/system-documents/commands.mts';
import { AgentCancellation } from '../../src/agent/cancellation.mts';

async function createServiceFixture(t: test.TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'ra-conv-switch-perf-'));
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

async function seedConversationEvents(
  store: AppStore,
  conversationId: string,
  eventCount: number,
): Promise<void> {
  const turnId = randomUUID();
  const itemId = randomUUID();
  const requestId = randomUUID();
  await using guard = await store.connection();
  const db = guard.raw;
  await db.exec('BEGIN IMMEDIATE');
  try {
    await db.run(
      'INSERT INTO agent_conversations(id, title, archived, durable_count) VALUES (?1, ?2, 0, ?3)',
      [conversationId, `Conv ${conversationId.slice(0, 8)}`, eventCount],
    );
    const model = { providerId: 'openai', modelId: 'gpt-5.4', revision: null };
    const BATCH_SIZE = 250;
    for (let batchStart = 0; batchStart < eventCount; batchStart += BATCH_SIZE) {
      const batchEnd = Math.min(eventCount, batchStart + BATCH_SIZE);
      const placeholders: string[] = [];
      const params: unknown[] = [];
      for (let ordinal = batchStart; ordinal < batchEnd; ordinal++) {
        const seq = BigInt(ordinal + 1);
        const payload =
          ordinal === 0
            ? ({ type: 'turnStarted', turnId, contextSnapshotId: randomUUID(), model, taskKind: 'regular' } as const)
            : ordinal === eventCount - 1 && eventCount >= 2
              ? ({ type: 'turnFinished', turnId, outcome: 'completed' } as const)
              : ordinal === eventCount - 2 && eventCount >= 5
                ? ({ type: 'itemCompleted', turnId, itemId } as const)
                : ordinal === 1 && eventCount >= 5
                  ? ({ type: 'phaseChanged', turnId, phase: 'runningModel' } as const)
                  : ordinal === 2 && eventCount >= 5
                    ? ({ type: 'itemStarted', turnId, itemId, kind: { type: 'assistantMessage' } } as const)
                    : ({ type: 'textDelta', turnId, itemId, text: `chunk-${ordinal} ` } as const);
        const event = AgentEvent.new(
          conversationId as ConversationId,
          seq,
          1700000000000n + seq,
          requestId,
          payload,
        );
        const payloadJson = Buffer.from(encodeAgentEvent(event)).toString('utf8');
        const base = params.length;
        placeholders.push(`(?${base + 1}, ?${base + 2}, 1, ?${base + 3})`);
        params.push(conversationId, ordinal, payloadJson);
      }
      await db.run(
        `INSERT INTO agent_journal_records(conversation_id, ordinal, schema_version, payload_json) VALUES ${placeholders.join(', ')}`,
        params,
      );
    }
    await db.exec('COMMIT');
  } catch (cause) {
    if (db.inTransaction) await db.exec('ROLLBACK');
    throw cause;
  }
}

test('opening 150 conversations evicts idle LRU sessions without Capacity error while preserving active sessions', async t => {
  const { store, service } = await createServiceFixture(t);
  const ids: string[] = [];
  for (let i = 0; i < 150; i++) {
    const id = randomUUID();
    ids.push(id);
    await seedConversationEvents(store, id, 2);
  }

  // Open conversation 0 and mark it active in taskRegistry so it must never be evicted.
  const pinnedActiveId = ids[0]!;
  assert.equal(await service.openWatermark(pinnedActiveId as ConversationId), 2n);
  let releaseActiveTask!: () => void;
  const activeTaskGate = new Promise<void>(resolve => {
    releaseActiveTask = resolve;
  });
  const activeTask = service.tasks().start(pinnedActiveId as ConversationId, async () => {
    await activeTaskGate;
  });

  try {
    for (let i = 1; i < ids.length; i++) {
      const wm = await service.openWatermark(ids[i]! as ConversationId);
      assert.equal(wm, 2n);
    }
    assert.ok(service.sessions.size <= MAX_OPEN_SESSIONS);
    // Active conversation was never evicted.
    assert.ok(service.sessions.has(pinnedActiveId as ConversationId));

    // Reopening an evicted idle conversation restores cleanly with the exact watermark.
    const evictedId = ids[1]!;
    assert.equal(service.sessions.has(evictedId as ConversationId), false);
    assert.equal(await service.openWatermark(evictedId as ConversationId), 2n);
  } finally {
    releaseActiveTask();
    await activeTask.wait();
  }
});

test('cold open prewarms history snapshot so first readPage hits cache with zero extra DB scan and preserves exact wire JSON', async t => {
  const { store, service } = await createServiceFixture(t);
  const convId = randomUUID();
  await seedConversationEvents(store, convId, 12);

  const openResult = await agentOpenSession(service, { conversationId: convId });
  assert.equal(openResult.watermark, 12n);

  // Spy on compactionDb.lock() to verify readPage(afterSeq: 0, snapshotId: null) performs zero DB scans.
  const db = service.compactionDb!;
  let lockCalls = 0;
  const originalLock = db.lock.bind(db);
  db.lock = (async (...args: Parameters<typeof db.lock>) => {
    lockCalls++;
    return originalLock(...args);
  }) as typeof db.lock;

  try {
    const page1 = await readPage(service, {
      conversationId: convId,
      afterSeq: 0n,
      limit: 5,
      snapshotId: null,
    });
    assert.equal(lockCalls, 0, 'first readPage after cold open must hit prewarmed snapshot without scanning SQLite again');
    assert.equal(page1.watermark, 12n);
    assert.equal(page1.events.length, 5);
    assert.equal(page1.nextAfterSeq, 5n);
    assert.ok(page1.snapshotId !== null);

    // Wire JSON matches original HistoryResponseSerde contract.
    const encoded = Buffer.from(HistoryResponseSerde.encode(page1)).toString('utf8');
    const parsed = JSON.parse(encoded) as { events: Array<{ conversationId: string; seq: number }> };
    assert.equal(parsed.events.length, 5);
    assert.equal(parsed.events[0]?.conversationId, convId);
    assert.equal(parsed.events[0]?.seq, 1);

    // Second page using returned snapshotId also hits cache with zero DB scans.
    const page2 = await readPage(service, {
      conversationId: convId,
      afterSeq: 5n,
      limit: 10,
      snapshotId: page1.snapshotId,
    });
    assert.equal(lockCalls, 0);
    assert.equal(page2.events.length, 7);
    assert.equal(page2.nextAfterSeq, null);
  } finally {
    db.lock = originalLock;
  }
});

test('invalidation racing with capture rejects stale snapshot without polluting cache', async t => {
  const { store, service } = await createServiceFixture(t);
  const convId = randomUUID() as ConversationId;
  await seedConversationEvents(store, convId, 6);

  const db = service.compactionDb!;
  const originalLock = db.lock.bind(db);
  let invalidatedDuringCapture = false;
  db.lock = (async (...args: Parameters<typeof db.lock>) => {
    const guard = await originalLock(...args);
    if (!invalidatedDuringCapture) {
      invalidatedDuringCapture = true;
      // Simulate a concurrent invalidation while capture is running outside historySnapshots.mutex.
      await service.invalidateHistorySnapshots(convId);
    }
    return guard;
  }) as typeof db.lock;

  try {
    await assert.rejects(
      () => service.readRawFrozenHistory(HistoryQuery.new(convId, 0n, 500), null),
      (err: unknown) => err instanceof HistorySnapshotError && err.kind === 'Expired',
    );
    assert.equal(
      service.historySnapshots.snapshots.some(s => s.conversation === convId),
      false,
      'stale snapshot must not be inserted into cache after concurrent invalidation',
    );
  } finally {
    db.lock = originalLock;
  }
});

test('capture aborts immediately when AbortSignal fires and releases database lock cleanly', async t => {
  const { store, service } = await createServiceFixture(t);
  const convId = randomUUID() as ConversationId;
  await seedConversationEvents(store, convId, 20);

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => capture(service.compactionDb!, HistoryQuery.new(convId, 0n, 500), performance.now(), controller.signal),
    (err: unknown) => err instanceof HistorySnapshotError && err.kind === 'Aborted',
  );

  // Database lock must remain healthy and immediately acquirable after abort.
  const guard = await service.compactionDb!.lock();
  await guard.close();
});

test('5,000-event conversation cold open + full paginated read completes accurately and quickly', async t => {
  const { store, service } = await createServiceFixture(t);
  const convId = randomUUID();
  const totalEvents = 5000;
  await seedConversationEvents(store, convId, totalEvents);

  const startedAt = performance.now();
  const opened = await agentOpenSession(service, { conversationId: convId });
  assert.equal(opened.watermark, BigInt(totalEvents));

  let afterSeq = 0n;
  let snapshotId: string | null = null;
  let collected = 0;
  for (;;) {
    const page = await readPage(service, {
      conversationId: convId,
      afterSeq,
      limit: 500,
      snapshotId,
    });
    snapshotId = page.snapshotId;
    collected += page.events.length;
    if (page.nextAfterSeq === null) break;
    afterSeq = page.nextAfterSeq;
  }
  const elapsedMs = performance.now() - startedAt;
  assert.equal(collected, totalEvents);
  assert.ok(elapsedMs < 10_000, `5,000-event cold open + read took ${elapsedMs.toFixed(1)}ms`);
  console.log(`[perf] 5000-event cold open + 10x500 readPage: ${elapsedMs.toFixed(1)}ms`);
});

test('agent_read_conversation_bootstrap matches all 7 individual commands field-for-field', async t => {
  const { store } = await createServiceFixture(t);
  const convId = randomUUID();
  await seedConversationEvents(store, convId, 2);

  await agentSetConversationGoalPolicy(store, convId, true);
  await activateConversationGoal(store, convId, 'First completed goal', 8);
  await updateConversationGoalByModel(store, convId, { status: 'complete', summary: 'Finished cleanly' });
  await activateConversationGoal(store, convId, 'Active ongoing goal', 12);
  await agentSetConversationWebAccess(store, convId, 'deny');

  // Seed one pending plugin tool approval and one pending system document approval in memory.
  const toolController = new AbortController();
  const docCancel = new AgentCancellation();
  const pendingToolPromise = store.pluginToolApprovals().ask(
    {
      conversationId: convId,
      callId: randomUUID(),
      pluginId: 'ra-test-plugin',
      toolName: 'write_item',
      displayToolName: 'Write Item',
      description: 'Test write approval',
      argumentsJson: '{"ok":true}',
      riskLevel: 'risky',
    },
    { signal: toolController.signal },
  );
  const pendingDocPromise = store.systemDocumentApprovals().ask(
    convId,
    {
      id: 'user-profile',
      name: 'User Profile',
      workflow: 'profile',
      path: '/system/user-profile.md',
      revision: 'rev-1',
      content: 'before',
      baseline: 'before',
    },
    'after',
    docCancel,
  );

  try {
    const bootstrap = await agentReadConversationBootstrap(store, convId);
    const [
      goalPolicy,
      goal,
      goalHistory,
      webAccessPolicy,
      subtasks,
      pendingPluginToolApprovals,
      pendingSystemDocumentApprovals,
    ] = await Promise.all([
      agentGetConversationGoalPolicy(store, convId),
      agentGetConversationGoal(store, convId),
      agentListConversationGoalHistory(store, convId),
      agentGetWebAccessPolicy(store, convId),
      subtaskCommands.list(store, convId, 64),
      agentPluginToolsPending(store, convId),
      systemDocumentsPending(store, convId),
    ]);

    assert.equal(bootstrap.schemaVersion, 1);
    assert.equal(bootstrap.conversationId, convId);
    assert.deepEqual(bootstrap.goalPolicy, goalPolicy);
    assert.deepEqual(bootstrap.goal, goal);
    assert.deepEqual(bootstrap.goalHistory, goalHistory);
    assert.deepEqual(bootstrap.webAccessPolicy, webAccessPolicy);
    assert.deepEqual(bootstrap.subtasks, subtasks);
    assert.deepEqual(bootstrap.pendingPluginToolApprovals, pendingPluginToolApprovals);
    assert.deepEqual(bootstrap.pendingSystemDocumentApprovals, pendingSystemDocumentApprovals);
    assert.equal(bootstrap.pendingPluginToolApprovals.length, 1);
    assert.equal(bootstrap.pendingSystemDocumentApprovals.length, 1);

    // Ensure ConversationBootstrapSerde and Core command table codecs round-trip cleanly.
    const decodedArgs = decodeCommandArguments(
      'agent_read_conversation_bootstrap',
      Buffer.from(JSON.stringify({ conversationId: convId })),
    );
    assert.deepEqual(decodedArgs, { conversationId: convId });
    assert.equal(typeof commandExecutors.agent_read_conversation_bootstrap, 'function');
    const encodedResult = encodeCoreCommandResult('agent_read_conversation_bootstrap', bootstrap);
    const decoded = ConversationBootstrapSerde.decode(encodedResult.bytes);
    assert.deepEqual(decoded, bootstrap);
  } finally {
    toolController.abort();
    await docCancel.cancel();
    await Promise.allSettled([pendingToolPromise, pendingDocPromise]);
  }
});

test('70,000-event ultra-long conversation reads completely via sliding-window snapshots without TooLarge', async t => {
  const { store, service } = await createServiceFixture(t);
  const convId = randomUUID();
  const totalEvents = 70_000;
  await seedConversationEvents(store, convId, totalEvents);

  const startedAt = performance.now();
  const opened = await agentOpenSession(service, { conversationId: convId });
  assert.equal(opened.watermark, BigInt(totalEvents));

  let afterSeq = 0n;
  let snapshotId: string | null = null;
  let firstSnapshotId: string | null = null;
  let pageCount = 0;
  let expectedSeq = 1n;
  for (;;) {
    const page = await readPage(service, {
      conversationId: convId,
      afterSeq,
      limit: 500,
      snapshotId,
    });
    assert.equal(page.watermark, BigInt(totalEvents));
    if (firstSnapshotId === null) {
      firstSnapshotId = page.snapshotId;
    } else {
      assert.equal(page.snapshotId, firstSnapshotId, 'sliding window must keep the same frozen snapshotId');
    }
    snapshotId = page.snapshotId;
    pageCount++;
    for (const rawEvent of page.events) {
      const seq = (rawEvent as { readonly seq: bigint }).seq;
      assert.equal(seq, expectedSeq);
      expectedSeq++;
    }
    if (page.nextAfterSeq === null) break;
    afterSeq = page.nextAfterSeq;
  }
  const elapsedMs = performance.now() - startedAt;
  assert.equal(expectedSeq - 1n, BigInt(totalEvents));
  assert.ok(pageCount >= 140, `expected at least 140 pages for 70,000 events, got ${pageCount}`);
  console.log(`[perf] 70000-event cold open + ${pageCount}x500 sliding-window readPage: ${elapsedMs.toFixed(1)}ms`);
});
