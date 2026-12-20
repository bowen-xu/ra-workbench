// Run after core runtime build with node --no-experimental-strip-types --test.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { AppStore } from '../../src/storage/index.mts';
import { AppStorePorts } from '../../src/storage/ports.mts';
import { RuntimeEvents } from '../../src/runtime-events.mts';
import { openNoteProjectionRuntime } from '../../src/notes/catalog/node-runtime.mts';
import { ContextCatalogSource } from '../../src/agent/context-catalog.mts';
import {
  applyContextRestriction,
  parseContextRestriction,
} from '../../src/agent/subagents/context-restriction.mts';
import { getSubagentBinding } from '../../src/agent/subagents/repository.mts';
import {
  check as checkContextConfiguration,
  ConfigurationSerde,
  readIn as readContextConfigurationIn,
} from '../../src/agent/context-session/configuration.mts';
import {
  agentPluginToolsDecide,
  agentPluginToolsPending,
  grantPluginToolForSession,
  isPluginToolGranted,
  PluginToolApprovalDecisionSerde,
  PluginToolApprovalRequestSerde,
} from '../../src/agent/plugin-tool-approvals.mts';
import { AgentCancellation } from '../../src/agent/cancellation.mts';
import { RequestSerde as SystemDocumentApprovalRequestSerde } from '../../src/system-documents/approvals.mts';
import { systemDocumentsDecide, systemDocumentsPending } from '../../src/system-documents/commands.mts';

async function createTestStoreFixture(t: test.TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'ra-subagent-ctx-approvals-'));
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

test('migration v8 -> v9 adds context_restriction_json, backfills explorer rows, and survives cold reopen', async t => {
  const { open } = await createTestStoreFixture(t);
  const parentId = randomUUID();
  const explorerId = randomUUID();
  const workerId = randomUUID();

  // 1. Roll back to version 8 table shape and seed existing explorer + worker bindings.
  {
    const store = await open();
    try {
      await using guard = await store.connection();
      const db = guard.raw;
      await db.exec('PRAGMA foreign_keys = OFF;');
      await db.exec('DROP TABLE IF EXISTS agent_subagent_bindings;');
      await db.exec(`
        CREATE TABLE "agent_subagent_bindings" (
          "conversation_id" TEXT PRIMARY KEY NOT NULL REFERENCES "agent_conversations"("id") ON DELETE CASCADE,
          "parent_conversation_id" TEXT NOT NULL REFERENCES "agent_conversations"("id") ON DELETE CASCADE,
          "parent_turn_id" TEXT NOT NULL,
          "call_id" TEXT NOT NULL,
          "title" TEXT NOT NULL CHECK (length(trim("title")) BETWEEN 1 AND 180),
          "agent_type" TEXT NOT NULL DEFAULT 'explorer' CHECK ("agent_type" IN ('explorer', 'worker', 'default')),
          "focus_label" TEXT,
          "summary_text" TEXT,
          "closed_at" TEXT,
          "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );
      `);
      await db.run('DELETE FROM migration_checksums WHERE version >= 9');
      await db.run('DELETE FROM schema_migrations WHERE version >= 9');
      await db.exec('PRAGMA foreign_keys = ON;');

      await db.run('INSERT INTO agent_conversations(id, title) VALUES (?1, ?2)', [parentId, 'Main']);
      await db.run('INSERT INTO agent_conversations(id, title) VALUES (?1, ?2)', [explorerId, 'Explorer Subagent']);
      await db.run('INSERT INTO agent_conversations(id, title) VALUES (?1, ?2)', [workerId, 'Worker Subagent']);
      await db.run(
        `INSERT INTO agent_subagent_bindings(conversation_id, parent_conversation_id, parent_turn_id, call_id, title, agent_type, focus_label)
         VALUES (?1, ?2, ?3, ?4, ?5, 'explorer', '文献调研')`,
        [explorerId, parentId, randomUUID(), 'call-exp', 'Explorer Subagent'],
      );
      await db.run(
        `INSERT INTO agent_subagent_bindings(conversation_id, parent_conversation_id, parent_turn_id, call_id, title, agent_type, focus_label)
         VALUES (?1, ?2, ?3, ?4, ?5, 'worker', '草稿撰写')`,
        [workerId, parentId, randomUUID(), 'call-wrk', 'Worker Subagent'],
      );
    } finally {
      await store.sharedAgentConnection().close();
    }
  }

  // 2. Reopen -> migrates v8 -> v9 and backfills explorer restriction.
  {
    const upgraded = await open();
    try {
      await using guard = await upgraded.connection();
      const explorer = await getSubagentBinding(guard.raw, explorerId);
      const worker = await getSubagentBinding(guard.raw, workerId);
      assert.equal(explorer?.contextRestrictionJson, '{"maxAccess":"readOnly"}');
      assert.equal(worker?.contextRestrictionJson, null);
      assert.deepEqual(parseContextRestriction(worker?.contextRestrictionJson, 'worker'), { maxAccess: null });
    } finally {
      await upgraded.sharedAgentConnection().close();
    }
  }

  // 3. Cold reopen -> verify persistence.
  {
    const reopened = await open();
    try {
      await using guard = await reopened.connection();
      const explorer = await getSubagentBinding(guard.raw, explorerId);
      assert.equal(explorer?.contextRestrictionJson, '{"maxAccess":"readOnly"}');
    } finally {
      await reopened.sharedAgentConnection().close();
    }
  }
});

test('applyContextRestriction strictly narrows without widening permissions or inventing resources', () => {
  const parentState: JsonValue = {
    schemaVersion: 1,
    persistent: [
      {
        label: '可写结构化对象',
        resource: { kind: 'structuredObject', resourceId: 'obj-1', access: 'readWrite' },
      },
      {
        label: '只读结构化对象',
        resource: { kind: 'structuredObject', resourceId: 'obj-2', access: 'readOnly' },
      },
      {
        label: '目录组',
        resource: {
          kind: 'workspaceDirectory',
          resourceId: 'dir-1',
          newMemberAccess: 'readWrite',
          groupAccess: 'readWrite',
          parts: [
            {
              label: '文件 A',
              selected: true,
              access: 'readWrite',
              resource: { kind: 'workspaceFile', resourceId: 'dir-1', path: 'a.md' },
            },
          ],
        },
      },
    ],
    temporary: [
      {
        label: '临时笔记',
        resource: { kind: 'note', resourceId: 'note-1' },
      },
    ],
  };

  // 1. maxAccess = readOnly downgrades every access/newMemberAccess/groupAccess/parts[].access
  const readOnly = applyContextRestriction(parentState, { maxAccess: 'readOnly' }) as Record<string, unknown>;
  const persistentRO = readOnly.persistent as Array<{ resource: Record<string, unknown> }>;
  assert.equal(persistentRO.length, 3);
  assert.equal(persistentRO[0]?.resource.access, 'readOnly');
  assert.equal(persistentRO[1]?.resource.access, 'readOnly');
  assert.equal(persistentRO[2]?.resource.newMemberAccess, 'readOnly');
  assert.equal(persistentRO[2]?.resource.groupAccess, 'readOnly');
  assert.equal((persistentRO[2]?.resource.parts as Array<{ access: string }>)[0]?.access, 'readOnly');

  // 2. allowedResourceKeys intersects with parent (nonexistent key is never added) + readOnlyResourceKeys narrows subset
  const narrowed = applyContextRestriction(parentState, {
    maxAccess: null,
    allowedResourceKeys: ['structuredObject:obj-1', 'structuredObject:obj-2', 'structuredObject:nonexistent'],
    readOnlyResourceKeys: ['structuredObject:obj-1'],
  }) as Record<string, unknown>;
  const persistentNarrow = narrowed.persistent as Array<{ resource: Record<string, unknown> }>;
  assert.equal(persistentNarrow.length, 2);
  assert.equal(persistentNarrow[0]?.resource.access, 'readOnly');
  assert.equal(persistentNarrow[1]?.resource.access, 'readOnly');
  assert.equal((narrowed.temporary as unknown[]).length, 0);

  // 3. excludedResourceKeys drops matching entries
  const excluded = applyContextRestriction(parentState, {
    maxAccess: null,
    excludedResourceKeys: ['structuredObject:obj-2', 'note:note-1'],
  }) as Record<string, unknown>;
  assert.equal((excluded.persistent as unknown[]).length, 2);
  assert.equal((excluded.temporary as unknown[]).length, 0);
});

test('subagent context configuration resolves live from parent, enforces explorer readOnly, and rejects direct writes', async t => {
  const { open } = await createTestStoreFixture(t);
  const store = await open();
  t.after(() => store.sharedAgentConnection().close());

  const parentId = randomUUID();
  const explorerId = randomUUID();
  const workerId = randomUUID();
  const objA = randomUUID();
  const objB = randomUUID();

  await using guard = await store.connection();
  const db = guard.raw;
  await db.run('INSERT INTO agent_conversations(id, title) VALUES (?1, ?2)', [parentId, 'Main']);
  await db.run('INSERT INTO agent_conversations(id, title) VALUES (?1, ?2)', [explorerId, 'Explorer']);
  await db.run('INSERT INTO agent_conversations(id, title) VALUES (?1, ?2)', [workerId, 'Worker']);
  await db.run(
    `INSERT INTO agent_subagent_bindings(conversation_id, parent_conversation_id, parent_turn_id, call_id, title, agent_type, focus_label, context_restriction_json)
     VALUES (?1, ?2, ?3, ?4, 'Explorer', 'explorer', '文献核查', '{"maxAccess":"readOnly"}')`,
    [explorerId, parentId, randomUUID(), 'call-1'],
  );
  await db.run(
    `INSERT INTO agent_subagent_bindings(conversation_id, parent_conversation_id, parent_turn_id, call_id, title, agent_type, focus_label, context_restriction_json)
     VALUES (?1, ?2, ?3, ?4, 'Worker', 'worker', null, '{"maxAccess":null}')`,
    [workerId, parentId, randomUUID(), 'call-2'],
  );

  // Before parent has any saved configuration, subagent gets empty state + inherited metadata.
  const emptyInherited = await readContextConfigurationIn(db, explorerId);
  assert.ok(emptyInherited !== null);
  assert.equal(emptyInherited.revision, 0n);
  assert.deepEqual(emptyInherited.inherited, {
    parentConversationId: parentId,
    agentType: 'explorer',
    maxAccess: 'readOnly',
    focusLabel: '文献核查',
  });

  // Save parent configuration rev 1 with objA (readWrite).
  const stateV1 = {
    schemaVersion: 1,
    persistent: [{ label: '对象 A', resource: { kind: 'structuredObject', resourceId: objA, access: 'readWrite' } }],
    temporary: [],
  };
  await db.run(
    `INSERT INTO agent_context_configurations(conversation_id, revision, state_json, updated_at)
     VALUES (?1, 1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ','now'))`,
    [parentId, JSON.stringify(stateV1)],
  );

  const explorerV1 = await readContextConfigurationIn(db, explorerId);
  const workerV1 = await readContextConfigurationIn(db, workerId);
  assert.equal(explorerV1?.revision, 1n);
  assert.equal(
    ((explorerV1?.state as Record<string, unknown>).persistent as Array<{ resource: { access: string } }>)[0]?.resource.access,
    'readOnly',
  );
  assert.equal(
    ((workerV1?.state as Record<string, unknown>).persistent as Array<{ resource: { access: string } }>)[0]?.resource.access,
    'readWrite',
  );

  // Update parent configuration rev 2 (add objB) -> child reads reflect it live!
  const stateV2 = {
    schemaVersion: 1,
    persistent: [
      { label: '对象 A', resource: { kind: 'structuredObject', resourceId: objA, access: 'readWrite' } },
      { label: '对象 B', resource: { kind: 'structuredObject', resourceId: objB, access: 'readWrite' } },
    ],
    temporary: [],
  };
  await db.run(
    `UPDATE agent_context_configurations SET revision = 2, state_json = ?2 WHERE conversation_id = ?1`,
    [parentId, JSON.stringify(stateV2)],
  );
  const explorerV2 = await readContextConfigurationIn(db, explorerId);
  assert.equal(explorerV2?.revision, 2n);
  assert.equal(((explorerV2?.state as Record<string, unknown>).persistent as unknown[]).length, 2);

  // ConfigurationSerde round-trips inherited metadata.
  const encoded = ConfigurationSerde.encode(explorerV2!);
  const decoded = ConfigurationSerde.decode(encoded);
  assert.deepEqual(decoded.inherited, explorerV2!.inherited);

  // Direct write to subagent configuration is rejected with InvalidInput.
  await assert.rejects(
    () => checkContextConfiguration(db, explorerId, true),
    (err: unknown) => err instanceof Error && (err as { readonly kind?: string }).kind === 'InvalidInput',
  );
});

test('plugin tool grants inherit from parent and concurrent subagent approvals bubble, batch-approve, scope-approve, and clean up on abort', async t => {
  const { open } = await createTestStoreFixture(t);
  const store = await open();
  t.after(() => store.sharedAgentConnection().close());

  const parentId = randomUUID();
  const childA = randomUUID();
  const childB = randomUUID();
  {
    await using guard = await store.connection();
    const db = guard.raw;
    await db.run('INSERT INTO agent_conversations(id, title) VALUES (?1, ?2)', [parentId, 'Main']);
    await db.run('INSERT INTO agent_conversations(id, title) VALUES (?1, ?2)', [childA, '子智能体 A']);
    await db.run('INSERT INTO agent_conversations(id, title) VALUES (?1, ?2)', [childB, '子智能体 B']);
    await db.run(
      `INSERT INTO agent_subagent_bindings(conversation_id, parent_conversation_id, parent_turn_id, call_id, title, agent_type)
       VALUES (?1, ?2, ?3, 'c-a', '子智能体 A', 'worker')`,
      [childA, parentId, randomUUID()],
    );
    await db.run(
      `INSERT INTO agent_subagent_bindings(conversation_id, parent_conversation_id, parent_turn_id, call_id, title, agent_type)
       VALUES (?1, ?2, ?3, 'c-b', '子智能体 B', 'worker')`,
      [childB, parentId, randomUUID()],
    );
  }

  // 1. Grant inheritance: parent grant applies to children.
  assert.equal(await isPluginToolGranted(store, childA, 'demo__already_granted'), false);
  await grantPluginToolForSession(store, parentId, 'demo__already_granted');
  assert.equal(await isPluginToolGranted(store, childA, 'demo__already_granted'), true);
  assert.equal(await isPluginToolGranted(store, childB, 'demo__already_granted'), true);

  // 2. Concurrent subagent approvals bubble to parent in createdAtMs ASC order; allow_session batch-approves siblings.
  const approvals = store.pluginToolApprovals();
  const askA = approvals.ask({
    conversationId: childA,
    rootConversationId: parentId,
    sourceSubagentTitle: '子智能体 A',
    createdAtMs: 1000,
    callId: 'call-1',
    pluginId: 'demo',
    toolName: 'demo__write_doc',
    displayToolName: 'write_doc',
    description: 'Write document',
    argumentsJson: '{}',
    riskLevel: 'risky',
  });
  const askB = approvals.ask({
    conversationId: childB,
    rootConversationId: parentId,
    sourceSubagentTitle: '子智能体 B',
    createdAtMs: 2000,
    callId: 'call-2',
    pluginId: 'demo',
    toolName: 'demo__write_doc',
    displayToolName: 'write_doc',
    description: 'Write document',
    argumentsJson: '{}',
    riskLevel: 'risky',
  });

  const pendingOnParent = agentPluginToolsPending(store, parentId);
  assert.equal(pendingOnParent.length, 2);
  assert.equal(pendingOnParent[0]?.sourceSubagentTitle, '子智能体 A');
  assert.equal(pendingOnParent[0]?.rootConversationId, parentId);
  assert.equal(pendingOnParent[1]?.sourceSubagentTitle, '子智能体 B');

  // Serde round-trip check for request and new decision variant.
  assert.deepEqual(
    PluginToolApprovalRequestSerde.decode(PluginToolApprovalRequestSerde.encode(pendingOnParent[0]!)),
    pendingOnParent[0],
  );
  assert.equal(
    PluginToolApprovalDecisionSerde.decode(PluginToolApprovalDecisionSerde.encode('allow_subagent_session')),
    'allow_subagent_session',
  );

  // Parent approves with allow_session -> grants parent AND resolves sibling B!
  await agentPluginToolsDecide(store, parentId, pendingOnParent[0]!.id, 'allow_session');
  assert.equal(await askA, 'allow_session');
  assert.equal(await askB, 'allow_session');
  assert.equal(agentPluginToolsPending(store, parentId).length, 0);
  assert.equal(await isPluginToolGranted(store, parentId, 'demo__write_doc'), true);

  // 3. allow_subagent_session grants ONLY the targeted subagent; sibling stays pending until aborted.
  const abortB = new AbortController();
  const askScopedA = approvals.ask({
    conversationId: childA,
    rootConversationId: parentId,
    sourceSubagentTitle: '子智能体 A',
    createdAtMs: 3000,
    callId: 'call-3',
    pluginId: 'demo',
    toolName: 'demo__delete_item',
    displayToolName: 'delete_item',
    description: 'Delete item',
    argumentsJson: '{}',
    riskLevel: 'risky',
  });
  const askScopedB = approvals.ask(
    {
      conversationId: childB,
      rootConversationId: parentId,
      sourceSubagentTitle: '子智能体 B',
      createdAtMs: 4000,
      callId: 'call-4',
      pluginId: 'demo',
      toolName: 'demo__delete_item',
      displayToolName: 'delete_item',
      description: 'Delete item',
      argumentsJson: '{}',
      riskLevel: 'risky',
    },
    { signal: abortB.signal },
  );

  const pendingScoped = agentPluginToolsPending(store, parentId);
  assert.equal(pendingScoped.length, 2);
  await agentPluginToolsDecide(store, parentId, pendingScoped[0]!.id, 'allow_subagent_session');
  assert.equal(await askScopedA, 'allow_subagent_session');
  assert.equal(await isPluginToolGranted(store, childA, 'demo__delete_item'), true);
  assert.equal(await isPluginToolGranted(store, parentId, 'demo__delete_item'), false);
  assert.equal(await isPluginToolGranted(store, childB, 'demo__delete_item'), false);

  // Sibling B is still waiting in queue; aborting B cleans it up automatically.
  assert.equal(agentPluginToolsPending(store, parentId).length, 1);
  abortB.abort();
  await assert.rejects(() => askScopedB);
  assert.equal(agentPluginToolsPending(store, parentId).length, 0);
});

test('system document approvals bubble to root conversation and can be decided from parent', async t => {
  const { open } = await createTestStoreFixture(t);
  const store = await open();
  t.after(() => store.sharedAgentConnection().close());

  const parentId = randomUUID();
  const childId = randomUUID();
  const cancellation = new AgentCancellation();
  const askPromise = store.systemDocumentApprovals().ask(
    childId,
    {
      id: 'AGENTS.md',
      name: 'AGENTS.md',
      path: 'AGENTS.md',
      workflow: 'general',
      content: 'old',
      revision: 'rev-1',
      baseline: 'old',
    },
    'new',
    cancellation,
    {
      rootConversationId: parentId,
      sourceSubagentTitle: '文档编辑子智能体',
      createdAtMs: 5000,
    },
  );

  const pending = systemDocumentsPending(store, parentId);
  assert.equal(pending.length, 1);
  assert.equal(pending[0]?.conversationId, childId);
  assert.equal(pending[0]?.rootConversationId, parentId);
  assert.equal(pending[0]?.sourceSubagentTitle, '文档编辑子智能体');
  assert.equal(pending[0]?.createdAtMs, 5000);
  assert.deepEqual(
    SystemDocumentApprovalRequestSerde.decode(SystemDocumentApprovalRequestSerde.encode(pending[0]!)),
    pending[0],
  );

  systemDocumentsDecide(store, parentId, pending[0]!.id, true);
  await askPromise;
  assert.equal(systemDocumentsPending(store, parentId).length, 0);
});
