import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ToolCall } from '@research-assistant/agent-core/model';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { PluginDataOperation } from '@research-assistant/workbench-backend-sdk/plugin-data';
import {
  agentPluginToolsDecide,
  agentPluginToolsPending,
} from '../../src/agent/plugin-tool-approvals.mts';
import { PluginTools, type PluginToolCall } from '../../src/agent/plugin-tools.mts';
import { decodeAgentTools, resolvePluginAgentToolSemantics } from '../../src/plugin-data/agent-tools.mts';
import { AppStore } from '../../src/storage/app-store.mts';
import { migrate } from '../../src/storage/testing-migrations.mts';
import { openFixtureConnection } from '../original/agent/sqlite-fixture-owner.mts';

const PARAMS: Readonly<Record<string, unknown>> = {
  type: 'object',
  properties: { id: { type: 'string' }, title: { type: 'string' } },
  required: ['id'],
  additionalProperties: false,
};

function makeCall(callId: string, name: string, args: Record<string, unknown>): ToolCall {
  return { callId, name, namespace: null, arguments: args } as unknown as ToolCall;
}

test('decodeAgentTools validates mutating, concurrency, riskLevel, and receipt rules while preserving legacy readonly rules', () => {
  const ops: readonly PluginDataOperation[] = [
    { name: 'read_item', capability: 'demo.data', access: 'read' },
    { name: 'upsert_item', capability: 'demo.data', access: 'write' },
    { name: 'purge_all', capability: 'demo.data', access: 'write' },
  ];
  const decodeField = (toolEntry: Record<string, unknown>): string => {
    try {
      decodeAgentTools({ tools: [toolEntry] }, ops, true, field => {
        throw new Error(field);
      });
      return 'ok';
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  };

  // Legacy omitted sideEffect still rejects write operations
  assert.equal(
    decodeField({ name: 'save', description: 'Save item', parameters: PARAMS, operation: 'upsert_item' }),
    'agent.tools[0].operation',
  );

  // Explicit mutating tool over write operation succeeds when guarded by object-level resourceAccess or approval
  const decoded = decodeAgentTools(
    {
      tools: [
        {
          name: 'upsert',
          description: 'Create or update item.',
          parameters: PARAMS,
          operation: 'upsert_item',
          sideEffect: 'mutating',
          resourceAccess: { kind: 'demoItem', idArg: 'id', mode: 'write' },
        },
        {
          name: 'purge',
          description: 'Delete item permanently.',
          parameters: PARAMS,
          operation: 'purge_all',
          sideEffect: 'mutating',
          riskLevel: 'risky',
        },
      ],
    },
    ops,
    true,
    field => assert.fail(`unexpected invalid field: ${field}`),
  );
  assert.equal(decoded.length, 2);
  assert.deepEqual(resolvePluginAgentToolSemantics(decoded[0]!), {
    sideEffect: 'mutating',
    concurrency: 'serial',
    riskLevel: 'safe',
    requiresApproval: false,
    requiresResultReceipt: true,
  });
  assert.deepEqual(resolvePluginAgentToolSemantics(decoded[1]!), {
    sideEffect: 'mutating',
    concurrency: 'serial',
    riskLevel: 'risky',
    requiresApproval: true,
    requiresResultReceipt: true,
  });

  // Invalid combinations fail closed
  assert.equal(
    decodeField({
      name: 'bad_parallel',
      description: 'Parallel write.',
      parameters: PARAMS,
      operation: 'upsert_item',
      sideEffect: 'mutating',
      concurrency: 'parallel',
    }),
    'agent.tools[0].concurrency',
  );
  assert.equal(
    decodeField({
      name: 'bad_risk',
      description: 'Risky without approval.',
      parameters: PARAMS,
      operation: 'purge_all',
      sideEffect: 'mutating',
      riskLevel: 'risky',
      requiresApproval: false,
    }),
    'agent.tools[0].requiresApproval',
  );
  assert.equal(
    decodeField({
      name: 'bad_receipt',
      description: 'Mutating without receipt.',
      parameters: PARAMS,
      operation: 'upsert_item',
      sideEffect: 'mutating',
      requiresResultReceipt: false,
    }),
    'agent.tools[0].requiresResultReceipt',
  );
});

test('PluginTools enforces two-phase receipts, explorer readonly filtering, and interactive risky approval with session grants', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'plugin-tool-approval-'));
  const db = await openFixtureConnection(join(dir, 'test.sqlite'));
  t.after(async () => {
    if (db.open) await db.close();
    await rm(dir, { recursive: true, force: true });
  });
  await migrate(db);
  const store = await AppStore.forTest(db, join(dir, 'objects'));

  const pkg = {
    pluginId: 'demo-space',
    packageKey: 'b'.repeat(64),
    agentTools: [
      {
        name: 'get_item',
        description: 'Read item.',
        parameters: PARAMS,
        operation: 'read_item',
        capability: 'demo.data',
      },
      {
        name: 'save_item',
        description: 'Save item safely.',
        parameters: PARAMS,
        operation: 'upsert_item',
        capability: 'demo.data',
        sideEffect: 'mutating' as const,
        riskLevel: 'safe' as const,
      },
      {
        name: 'purge_item',
        description: 'Purge item permanently.',
        parameters: PARAMS,
        operation: 'purge_all',
        capability: 'demo.data',
        sideEffect: 'mutating' as const,
        riskLevel: 'risky' as const,
      },
    ],
  };

  // Explorer readonlyOnly filter excludes mutating tools
  const explorerTools = PluginTools.new(pkg, async () => ({ ok: true }), undefined, { readonlyOnly: true });
  assert.ok(explorerTools);
  assert.deepEqual(
    explorerTools.definitions().map(d => d.name),
    ['demo-space__get_item'],
  );

  const conversationId = randomUUID();
  await db.run('INSERT INTO agent_conversations (id, title) VALUES (?1, ?2)', [
    conversationId,
    'Plugin Tool Approval Test',
  ]);
  const submissionRequestId = randomUUID();
  const phases: string[] = [];
  const calls: PluginToolCall[] = [];

  const tools = PluginTools.new(
    pkg,
    async call => {
      calls.push(call);
      return { executed: call.operation, payload: call.payload } as JsonValue;
    },
    undefined,
    {
      store,
      conversationId,
      submissionRequestId,
      approvalTimeoutMs: 2_000,
      onPhaseChange: async phase => {
        phases.push(phase);
      },
    },
  )!;

  const readCall = makeCall('c-read', 'demo-space__get_item', { id: '1' });
  const safeWriteCall = makeCall('c-safe', 'demo-space__save_item', { id: '1', title: 'Hello' });
  const riskyCall1 = makeCall('c-risk-1', 'demo-space__purge_item', { id: '1' });
  const riskyCall2 = makeCall('c-risk-2', 'demo-space__purge_item', { id: '2' });
  const riskyCall3 = makeCall('c-risk-3', 'demo-space__purge_item', { id: '3' });

  // 1. Execution semantics flags
  assert.equal(tools.supportsParallel(readCall), true);
  assert.equal(tools.cancellationSafeToDrop(readCall), true);
  assert.equal(tools.requiresResultReceipt(readCall), false);

  assert.equal(tools.supportsParallel(safeWriteCall), false);
  assert.equal(tools.cancellationSafeToDrop(safeWriteCall), false);
  assert.equal(tools.requiresResultReceipt(safeWriteCall), true);

  // 2. Safe mutating tool executes without approval, passes deterministic requestId, and tracks two-phase receipt
  const safeOut = await tools.authorizeAndExecute(safeWriteCall);
  assert.equal(safeOut.is_error, false);
  assert.equal(phases.length, 0);
  assert.equal(calls.length, 1);
  assert.ok(typeof calls[0]!.requestId === 'string' && calls[0]!.requestId.length <= 128);
  assert.equal(tools.pendingReceiptFor('c-safe')?.requestId, calls[0]!.requestId);
  await tools.resultCommitted(safeWriteCall);
  assert.equal(tools.pendingReceiptFor('c-safe'), undefined);

  const waitForPending = async () => {
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline) {
      const rows = agentPluginToolsPending(store, conversationId);
      if (rows.length > 0) return rows;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail('timed out waiting for pending plugin tool approval');
  };

  // 3. Risky mutating tool pauses in awaitingApproval; user denies -> model gets structured error, backend not called
  const denyExecution = tools.authorizeAndExecute(riskyCall1);
  const pending1 = await waitForPending();
  assert.equal(pending1.length, 1);
  assert.equal(pending1[0]!.toolName, 'demo-space__purge_item');
  assert.deepEqual(phases, ['awaitingApproval']);

  await agentPluginToolsDecide(store, conversationId, pending1[0]!.id, 'deny');
  const deniedOut = await denyExecution;
  assert.equal(deniedOut.is_error, true);
  assert.equal(JSON.parse(deniedOut.content).code, 'tool_approval_denied');
  assert.equal(calls.length, 1, 'denied tool must never reach backend runner');
  assert.deepEqual(phases, ['awaitingApproval', 'runningTools']);

  // 4. Risky mutating tool approved with allow_session -> persists grant and executes; next call skips approval!
  const allowSessionExecution = tools.authorizeAndExecute(riskyCall2);
  const pending2 = await waitForPending();
  assert.equal(pending2.length, 1);
  await agentPluginToolsDecide(store, conversationId, pending2[0]!.id, 'allow_session');
  const allowedOut = await allowSessionExecution;
  assert.equal(allowedOut.is_error, false);
  assert.equal(calls.length, 2);
  await tools.resultCommitted(riskyCall2);

  // Subsequent risky call in the same session runs immediately without entering awaitingApproval!
  const phaseCountBefore = phases.length;
  const preAuthorizedOut = await tools.authorizeAndExecute(riskyCall3);
  assert.equal(preAuthorizedOut.is_error, false);
  assert.equal(phases.length, phaseCountBefore, 'already granted tool must skip interactive approval');
  assert.equal(calls.length, 3);
  await tools.resultCommitted(riskyCall3);
});
