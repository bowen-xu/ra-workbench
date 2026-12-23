// Run after core runtime build with node --no-experimental-strip-types --test.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AgentCancellation } from '../../src/agent/cancellation.mts';
import { ContextCatalogSource } from '../../src/agent/context-catalog.mts';
import { openNoteProjectionRuntime } from '../../src/notes/catalog/node-runtime.mts';
import { RuntimeEvents } from '../../src/runtime-events.mts';
import { AppStore } from '../../src/storage/index.mts';
import { AppStorePorts } from '../../src/storage/ports.mts';

test('systemDocumentApprovals emits unified platform approval-changed events on enqueue, decide, and cancel', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra-sysdoc-approval-events-'));
  const noteProjectionRuntime = await openNoteProjectionRuntime();
  const emitted: Array<{ readonly name: string; readonly payload: unknown }> = [];
  const store = await AppStore.openWithPaths(
    {
      dataDirectory: join(dir, 'data'),
      agentConfigurationDirectory: join(dir, 'config'),
    },
    AppStorePorts.withEvents(
      new RuntimeEvents((name, payload) => {
        emitted.push({ name, payload });
      }),
      {
        contextCatalogSource: new ContextCatalogSource(),
        noteProjectionRuntime,
      },
    ),
  );
  t.after(async () => {
    await store.sharedAgentConnection().close();
    noteProjectionRuntime.close();
    await rm(dir, { recursive: true, force: true });
  });

  const rootConv = randomUUID();
  const subConv = randomUUID();
  const doc = {
    id: 'user-profile',
    name: 'User Profile',
    workflow: 'profile',
    path: 'source://agents/prompts/user-profile.md',
    content: 'before',
    baseline: 'before',
    revision: 'rev-1',
  };

  // 1. Subagent bubbles approval to root conversation -> emits with both conversationId & rootConversationId.
  const ask1 = store.systemDocumentApprovals().ask(
    subConv,
    doc,
    'after-1',
    new AgentCancellation(),
    { rootConversationId: rootConv, sourceSubagentTitle: '子代理 A' },
  );
  await new Promise<void>(resolve => setImmediate(resolve));

  const approvalEvents = () =>
    emitted.filter(e => e.name === 'research-assistant:agent-plugin-tool-approval-changed');

  assert.equal(approvalEvents().length, 1);
  assert.deepEqual(approvalEvents()[0]?.payload, {
    conversationId: subConv,
    rootConversationId: rootConv,
  });

  // 2. Deciding the request emits again and resolves the pending ask.
  const pending = store.systemDocumentApprovals().pending(rootConv);
  assert.equal(pending.length, 1);
  store.systemDocumentApprovals().decide(rootConv, pending[0]!.id, true);
  await ask1;

  assert.equal(approvalEvents().length, 2);
  assert.deepEqual(approvalEvents()[1]?.payload, {
    conversationId: subConv,
    rootConversationId: rootConv,
  });

  // 3. Cancelling a queued approval removes it and emits a cleanup notification.
  const cancel = new AgentCancellation();
  const ask2 = store.systemDocumentApprovals().ask(rootConv, doc, 'after-2', cancel);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(approvalEvents().length, 3);

  await cancel.cancel();
  await assert.rejects(() => ask2);
  assert.equal(approvalEvents().length, 4);
  assert.deepEqual(approvalEvents()[3]?.payload, {
    conversationId: rootConv,
    rootConversationId: rootConv,
  });
});
