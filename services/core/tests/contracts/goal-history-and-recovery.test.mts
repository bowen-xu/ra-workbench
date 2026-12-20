// Run with node --experimental-transform-types --test.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AppStore } from '../../src/storage/index.mts';
import { AppStorePorts } from '../../src/storage/ports.mts';
import { RuntimeEvents } from '../../src/runtime-events.mts';
import { openNoteProjectionRuntime } from '../../src/notes/catalog/node-runtime.mts';
import { ContextCatalogSource } from '../../src/agent/context-catalog.mts';
import {
  accountConversationGoalUsage,
  activateConversationGoal,
  agentListConversationGoalHistory,
  clearConversationGoal,
  ConversationGoalHistoryRecordSerde,
  getConversationGoal,
  listConversationGoalHistory,
  reconcileActiveGoalsOnStartup,
  recordGoalContinuation,
  updateConversationGoalByModel,
} from '../../src/agent/goal-state.mts';

async function createTestStoreFixture(t: test.TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'ra-goal-history-'));
  const noteProjectionRuntime = await openNoteProjectionRuntime();
  t.after(async () => {
    noteProjectionRuntime.close();
    await rm(dir, { recursive: true, force: true });
  });
  const paths = {
    dataDirectory: join(dir, 'data'),
    agentConfigurationDirectory: join(dir, 'config'),
  };
  const open = () => AppStore.openWithPaths(
    paths,
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), {
      contextCatalogSource: new ContextCatalogSource(),
      noteProjectionRuntime,
    }),
  );
  return { open };
}

test('migration version 7 to version 8 backfills completed goals into history and survives cold reopen', async t => {
  const { open } = await createTestStoreFixture(t);
  const completedConvId = randomUUID();
  const activeConvId = randomUUID();

  // 1. Seed a version 7 database containing one completed goal and one active goal.
  {
    const store = await open();
    try {
      await using guard = await store.connection();
      const db = guard.raw;
      await db.run('DROP TABLE IF EXISTS agent_conversation_goal_history');
      await db.exec('ALTER TABLE agent_subagent_bindings DROP COLUMN context_restriction_json;');
      await db.run('DELETE FROM migration_checksums WHERE version >= 8');
      await db.run('DELETE FROM schema_migrations WHERE version >= 8');
      await db.run('INSERT INTO agent_conversations(id, title) VALUES (?1, ?2)', [completedConvId, 'Completed Goal Conv']);
      await db.run('INSERT INTO agent_conversations(id, title) VALUES (?1, ?2)', [activeConvId, 'Active Goal Conv']);
      await db.run(
        `INSERT INTO agent_conversation_goals (
           conversation_id, objective, status, summary, token_budget, tokens_used,
           time_used_seconds, continuation_count, max_continuations, created_at_ms, updated_at_ms
         ) VALUES (?1, ?2, 'complete', ?3, NULL, 12500, 42, 3, 16, 1700000000000, 1700000042000)`,
        [completedConvId, 'Verify historical migration backfill', 'All checks passed'],
      );
      await db.run(
        `INSERT INTO agent_conversation_goals (
           conversation_id, objective, status, summary, token_budget, tokens_used,
           time_used_seconds, continuation_count, max_continuations, created_at_ms, updated_at_ms
         ) VALUES (?1, ?2, 'active', NULL, NULL, 300, 5, 0, 16, 1700000050000, 1700000055000)`,
        [activeConvId, 'Still running goal'],
      );
    } finally {
      await store.sharedAgentConnection().close();
    }
  }

  // 2. Reopen -> automatically migrates to version 8 and backfills the completed goal.
  {
    const upgraded = await open();
    try {
      const completedHistory = await listConversationGoalHistory(upgraded, completedConvId);
      assert.equal(completedHistory.length, 1);
      assert.equal(completedHistory[0]?.conversationId, completedConvId);
      assert.equal(completedHistory[0]?.objective, 'Verify historical migration backfill');
      assert.equal(completedHistory[0]?.summary, 'All checks passed');
      assert.equal(completedHistory[0]?.tokensUsed, 12500);
      assert.equal(completedHistory[0]?.timeUsedSeconds, 42);
      assert.equal(completedHistory[0]?.continuationCount, 3);
      assert.equal(completedHistory[0]?.createdAtMs, 1700000000000);
      assert.equal(completedHistory[0]?.completedAtMs, 1700000042000);

      const activeHistory = await listConversationGoalHistory(upgraded, activeConvId);
      assert.deepEqual(activeHistory, []);
    } finally {
      await upgraded.sharedAgentConnection().close();
    }
  }

  // 3. Cold reopen -> verify backfilled history remains durable.
  {
    const reopened = await open();
    try {
      const completedHistory = await agentListConversationGoalHistory(reopened, completedConvId);
      assert.equal(completedHistory.length, 1);
      assert.equal(completedHistory[0]?.objective, 'Verify historical migration backfill');
      const roundTripped = ConversationGoalHistoryRecordSerde.decode(
        ConversationGoalHistoryRecordSerde.encode(completedHistory[0]!),
      );
      assert.deepEqual(roundTripped, completedHistory[0]);
    } finally {
      await reopened.sharedAgentConnection().close();
    }
  }
});

test('completing multiple goals in one conversation accumulates history in reverse completion order', async t => {
  const { open } = await createTestStoreFixture(t);
  const convId = randomUUID();
  const store = await open();
  t.after(() => store.sharedAgentConnection().close());

  {
    await using guard = await store.connection();
    await guard.raw.run('INSERT INTO agent_conversations(id, title) VALUES (?1, ?2)', [convId, 'Multi-goal Conv']);
  }

  // Goal 1
  await activateConversationGoal(store, convId, 'First research goal', 8);
  await accountConversationGoalUsage(store, convId, { tokenDelta: 4200, timeDeltaSeconds: 18 });
  await recordGoalContinuation(store, convId);
  await updateConversationGoalByModel(store, convId, { status: 'complete', summary: 'First goal verified.' });

  // Small delay to ensure strictly increasing completedAtMs.
  await new Promise(resolve => setTimeout(resolve, 10));

  // Goal 2 (activating a new goal must not erase Goal 1 from history)
  await activateConversationGoal(store, convId, 'Second research goal', 10);
  await accountConversationGoalUsage(store, convId, { tokenDelta: 9100, timeDeltaSeconds: 35 });
  await updateConversationGoalByModel(store, convId, { status: 'complete', summary: 'Second goal verified.' });

  // Clearing current goal must also preserve completed history.
  await clearConversationGoal(store, convId);
  assert.equal(await getConversationGoal(store, convId), null);

  const history = await listConversationGoalHistory(store, convId);
  assert.equal(history.length, 2);
  assert.equal(history[0]?.objective, 'Second research goal');
  assert.equal(history[0]?.summary, 'Second goal verified.');
  assert.equal(history[0]?.tokensUsed, 9100);
  assert.equal(history[0]?.timeUsedSeconds, 35);
  assert.equal(history[0]?.continuationCount, 0);

  assert.equal(history[1]?.objective, 'First research goal');
  assert.equal(history[1]?.summary, 'First goal verified.');
  assert.equal(history[1]?.tokensUsed, 4200);
  assert.equal(history[1]?.timeUsedSeconds, 18);
  assert.equal(history[1]?.continuationCount, 1);
  assert.ok((history[0]?.completedAtMs ?? 0) >= (history[1]?.completedAtMs ?? 0));
});

test('startup reconciliation pauses residual active goals without altering other statuses', async t => {
  const { open } = await createTestStoreFixture(t);
  const store = await open();
  t.after(() => store.sharedAgentConnection().close());

  const activeNoSummary = randomUUID();
  const activeWithSummary = randomUUID();
  const pausedConv = randomUUID();
  const blockedConv = randomUUID();
  const budgetConv = randomUUID();
  const usageConv = randomUUID();
  const completeConv = randomUUID();

  {
    await using guard = await store.connection();
    const db = guard.raw;
    const rows: readonly [string, string, string | null][] = [
      [activeNoSummary, 'active', null],
      [activeWithSummary, 'active', 'Existing progress note'],
      [pausedConv, 'paused', 'User paused'],
      [blockedConv, 'blocked', 'Needs credentials'],
      [budgetConv, 'budget_limited', 'Max continuations'],
      [usageConv, 'usage_limited', 'Usage limit'],
      [completeConv, 'complete', 'Finished'],
    ];
    for (const [id, status, summary] of rows) {
      await db.run('INSERT INTO agent_conversations(id, title) VALUES (?1, ?2)', [id, `Conv ${status}`]);
      await db.run(
        `INSERT INTO agent_conversation_goals (
           conversation_id, objective, status, summary, token_budget, tokens_used,
           time_used_seconds, continuation_count, max_continuations, created_at_ms, updated_at_ms
         ) VALUES (?1, ?2, ?3, ?4, NULL, 0, 0, 0, 16, 1700000000000, 1700000000000)`,
        [id, `Objective ${status}`, status, summary],
      );
    }
  }

  const pausedCount = await reconcileActiveGoalsOnStartup(store);
  assert.equal(pausedCount, 2);

  const g1 = await getConversationGoal(store, activeNoSummary);
  assert.equal(g1?.status, 'paused');
  assert.equal(g1?.summary, '应用上次运行意外中断，已自动暂停目标，可点击继续推进。');

  const g2 = await getConversationGoal(store, activeWithSummary);
  assert.equal(g2?.status, 'paused');
  assert.equal(g2?.summary, 'Existing progress note');

  assert.equal((await getConversationGoal(store, pausedConv))?.status, 'paused');
  assert.equal((await getConversationGoal(store, blockedConv))?.status, 'blocked');
  assert.equal((await getConversationGoal(store, budgetConv))?.status, 'budget_limited');
  assert.equal((await getConversationGoal(store, usageConv))?.status, 'usage_limited');
  assert.equal((await getConversationGoal(store, completeConv))?.status, 'complete');

  // Idempotent on second call.
  assert.equal(await reconcileActiveGoalsOnStartup(store), 0);
});
