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
    for (let ordinal = 0; ordinal < eventCount; ordinal++) {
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
      await db.run(
        'INSERT INTO agent_journal_records(conversation_id, ordinal, schema_version, payload_json) VALUES (?1, ?2, 1, ?3)',
        [conversationId, ordinal, payloadJson],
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
