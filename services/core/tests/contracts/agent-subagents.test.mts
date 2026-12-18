import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  checkModelSignal,
  ModelTransport,
  type ModelCapabilities,
  type ModelRequest,
  type ModelStream,
  type ModelStreamEvent,
} from '@research-assistant/agent-core/model';
import type { SubmissionInput, SubmissionRecord } from '@research-assistant/agent-core/submission';
import { OwnedToolRegistration } from '@research-assistant/agent-core/tool-registry';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { ContextCatalogSource } from '../../src/agent/context-catalog.mts';
import { ContextSourceProviders } from '../../src/agent/context-session/source-providers.mts';
import { RejectingToolExecutor } from '../../src/agent/composed-tools.mts';
import * as contextSession from '../../src/agent/context-session/index.mts';
import { DoclingPreparation } from '../../src/docling/preparation.mts';
import { saveParseResponse } from '../../src/docling/repository.mts';
import { GENERAL } from '../../src/agent/host-instructions.mts';
import { SqliteConversationStore } from '../../src/agent/repository/sqlite-store.mts';
import { SqliteSubmissionStore } from '../../src/agent/repository/submissions.mts';
import { AgentSessionService } from '../../src/agent/service.mts';
import {
  CLOSE_AGENT_TOOL,
  SEND_INPUT_TOOL,
  SPAWN_AGENT_TOOL,
  SubagentTools,
  subagentToolRegistration,
  WAIT_AGENT_TOOL,
} from '../../src/agent/subagents/index.mts';
import * as subtaskCommands from '../../src/agent/subtask-commands.mts';
import { openNoteProjectionRuntime } from '../../src/notes/catalog/node-runtime.mts';
import { RuntimeEvents } from '../../src/runtime-events.mts';
import { AppStore } from '../../src/storage/index.mts';
import { AppStorePorts } from '../../src/storage/ports.mts';

class ScriptedSubagentTransport extends ModelTransport {
  readonly requests: ModelRequest[] = [];
  constructor(
    private readonly responder: (request: ModelRequest, signal?: AbortSignal) => Promise<string>,
  ) {
    super();
  }
  override capabilities(): ModelCapabilities {
    return {
      vision: false,
      tools: true,
      parallelTools: true,
      reasoningEfforts: [],
    };
  }
  override async start(request: ModelRequest, signal?: AbortSignal): Promise<ModelStream> {
    checkModelSignal(signal);
    this.requests.push(structuredClone(request));
    const replyText = await this.responder(request, signal);
    checkModelSignal(signal);
    let events: ModelStreamEvent[] = [
      { kind: 'started', responseId: randomUUID(), actualModel: structuredClone(request.model) },
      { kind: 'textDelta', text: replyText },
      { kind: 'completed', reason: 'stop', endTurn: null },
    ];
    return {
      async next() {
        return events.shift() ?? null;
      },
      async [Symbol.asyncDispose]() {
        events = [];
      },
    } as ModelStream;
  }
}

function makeBaseInput(text: string): SubmissionInput {
  return {
    remoteCompactionV2: null,
    userInput: [],
    skillInstructions: [],
    instructions: [],
    instructionConfigs: [],
    skills: [],
    text,
    model: { providerId: 'deepseek', modelId: 'deepseek-v4-pro', revision: null },
    reasoningEffort: null,
    serviceTier: null,
    context: [
      {
        sourceId: 'note-source-1',
        kind: 'note',
        resourceId: 'note-1',
        revision: 'rev-1',
        anchor: JSON.stringify({
          content: 'resourceGrant',
          contextAccess: 'readWrite',
          resource: { kind: 'note', resourceId: 'note-1', access: 'readWrite' },
        }),
        text: JSON.stringify({ label: 'Authorized Note' }),
      },
    ],
  };
}

async function createTempHarness(t: test.TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'ra-subagents-test-'));
  const noteProjectionRuntime = await openNoteProjectionRuntime();
  const paths = {
    dataDirectory: join(dir, 'data'),
    agentConfigurationDirectory: join(dir, 'config'),
  };
  const openPorts = () =>
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), {
      contextCatalogSource: new ContextCatalogSource(),
      noteProjectionRuntime,
    });
  let store = await AppStore.openWithPaths(paths, openPorts());
  let sessions = new AgentSessionService(
    new SqliteConversationStore(store.sharedAgentConnection(), 'subagent-test'),
  );

  t.after(async () => {
    await sessions.tasks().shutdown();
    await store.sharedAgentConnection().close();
    noteProjectionRuntime.close();
    await rm(dir, { recursive: true, force: true });
  });

  const reopen = async () => {
    await sessions.tasks().shutdown();
    await store.sharedAgentConnection().close();
    store = await AppStore.openWithPaths(paths, openPorts());
    sessions = new AgentSessionService(
      new SqliteConversationStore(store.sharedAgentConnection(), 'subagent-test-reopen'),
    );
    return { store, sessions };
  };

  return { dir, paths, openPorts, getStore: () => store, getSessions: () => sessions, reopen };
}

async function startActiveParentTurn(
  store: AppStore,
  sessions: AgentSessionService,
  title = 'Parent Research Conversation',
): Promise<{
  readonly parentId: string;
  readonly parentRecord: SubmissionRecord;
  readonly releaseParent: () => void;
  readonly parentRunId: string;
}> {
  const parentId = randomUUID();
  {
    const guard = await store.sharedAgentConnection().lock();
    try {
      await guard.raw.run('INSERT INTO agent_conversations(id, title, archived) VALUES (?1, ?2, 0)', [
        parentId,
        title,
      ]);
    } finally {
      await guard.close();
    }
  }
  const parentRecord = await SqliteSubmissionStore.forApp(store).put(
    parentId,
    randomUUID(),
    makeBaseInput('Organize knowledge across chapters'),
  );
  let releaseParent!: () => void;
  const gate = new Promise<void>(resolve => {
    releaseParent = resolve;
  });
  const receipt = sessions.tasks().start(parentId, async signal => {
    await Promise.race([
      gate,
      new Promise<void>(resolve => {
        if (signal.isCancelled()) {
          resolve();
          return;
        }
        signal.signalOwner.signal.addEventListener('abort', () => resolve(), { once: true });
      }),
    ]);
  });
  return {
    parentId,
    parentRecord,
    releaseParent,
    parentRunId: receipt.runId(),
  };
}

test('migration 2 -> 3 upgrade, cold reopen, and internal conversation list isolation', async t => {
  const harness = await createTempHarness(t);
  const preExistingConvId = randomUUID();

  // Roll back to version 2 to verify upgrade path from deployed v2 database.
  {
    const store = harness.getStore();
    const guard = await store.connection();
    try {
      await guard.raw.run('INSERT INTO agent_conversations(id, title) VALUES (?1, ?2)', [
        preExistingConvId,
        'User Visible Chat',
      ]);
      await guard.raw.run('DROP VIEW IF EXISTS agent_internal_conversation_bindings');
      await guard.raw.run(
        `CREATE VIEW agent_internal_conversation_bindings AS
         SELECT conversation_id FROM agent_legacy_ai_run_bindings`,
      );
      await guard.raw.run('DROP TABLE IF EXISTS agent_subagent_bindings');
      await guard.raw.run('DELETE FROM migration_checksums WHERE version >= 3');
      await guard.raw.run('DELETE FROM schema_migrations WHERE version >= 3');
    } finally {
      await guard.close();
    }
  }

  // Reopen triggers migration 3 automatically.
  const { store, sessions } = await harness.reopen();
  const parent = await startActiveParentTurn(store, sessions, 'Main Textbook Study');
  const subagentTools = new SubagentTools({
    store,
    models: null,
    sessions,
    parentRecord: parent.parentRecord,
    host: 'General',
    baseInstructions: GENERAL,
    transportFactory: async ({ title }) =>
      new ScriptedSubagentTransport(async () => `Dossier for ${title}`),
  });

  const spawnOut = await subagentTools.authorizeAndExecute({
    callId: randomUUID(),
    namespace: null,
    name: SPAWN_AGENT_TOOL,
    arguments: { title: 'Chapter 1 Explorer', message: 'Extract chapter 1 concepts.' },
    rawArgumentsJson: '{}',
  });
  assert.equal(spawnOut.is_error, false);
  const spawned = JSON.parse(spawnOut.content) as { agentId: string };

  const waitOut = await subagentTools.authorizeAndExecute({
    callId: randomUUID(),
    namespace: null,
    name: WAIT_AGENT_TOOL,
    arguments: { ids: [spawned.agentId] },
    rawArgumentsJson: '{}',
  });
  assert.equal(waitOut.is_error, false);
  parent.releaseParent();

  // Cold reopen again and verify user conversation list excludes internal subagent conversation.
  const reopened = await harness.reopen();
  const visible = await contextSession.listConversations(reopened.store);
  const visibleIds = visible.map(row => row.conversationId);
  assert.ok(visibleIds.includes(preExistingConvId));
  assert.ok(visibleIds.includes(parent.parentId));
  assert.equal(visibleIds.includes(spawned.agentId), false, 'subagent must not pollute user conversation list');

  const childSummaries = await subtaskCommands.list(reopened.store, parent.parentId, null);
  assert.equal(childSummaries.length, 1);
  assert.equal(childSummaries[0]?.childConversationId, spawned.agentId);
  assert.equal(childSummaries[0]?.status, 'completed');
});

test('parallel spawn fan-out, max_threads=6 enforcement, close_agent slot recycling, explorer read-only & max_depth=1 stripping', async t => {
  const harness = await createTempHarness(t);
  const store = harness.getStore();
  const sessions = harness.getSessions();
  const parent = await startActiveParentTurn(store, sessions);

  const capturedTransports = new Map<string, ScriptedSubagentTransport>();
  const tools = new SubagentTools({
    store,
    models: null,
    sessions,
    parentRecord: parent.parentRecord,
    host: 'General',
    baseInstructions: GENERAL,
    transportFactory: async ({ title, record }) => {
      // Verify child conversations at depth=1 do NOT receive collaboration tools when subagentToolRegistration runs.
      const childReg = await subagentToolRegistration(
        {
          store,
          models: null,
          sessions,
          parentRecord: record,
          host: 'General',
          baseInstructions: GENERAL,
        },
        OwnedToolRegistration.new([], new RejectingToolExecutor()),
      );
      assert.equal(childReg.intoParts()[0].length, 0, 'depth=1 child must have collab tools stripped');

      const existing = capturedTransports.get(record.conversation_id);
      if (existing !== undefined) {
        return existing;
      }
      const transport = new ScriptedSubagentTransport(async () => `Extracted summary for ${title}`);
      capturedTransports.set(record.conversation_id, transport);
      return transport;
    },
  });

  const invoke = (name: string, args: Record<string, JsonValue>) =>
    tools.authorizeAndExecute({
      callId: randomUUID(),
      namespace: null,
      name,
      arguments: args,
      rawArgumentsJson: JSON.stringify(args),
    });

  // 1. Reject unauthorized focus escalation.
  const unauthorized = await invoke(SPAWN_AGENT_TOOL, {
    title: 'Unauthorized Probe',
    message: 'Read secret file',
    focus: { fileId: 'non-existent-unauth-file' },
  });
  assert.equal(unauthorized.is_error, true);
  assert.equal((JSON.parse(unauthorized.content) as { code: string }).code, 'invalid_focus_scope');

  // 2. Spawn 6 subagents concurrently in parallel (Wave 1).
  const wave1Results = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      invoke(SPAWN_AGENT_TOOL, {
        title: `Slice ${i + 1}`,
        message: `Read slice ${i + 1} thoroughly.`,
        agentType: 'explorer',
      }),
    ),
  );
  const wave1Ids: string[] = [];
  for (const res of wave1Results) {
    assert.equal(res.is_error, false, res.content);
    const parsed = JSON.parse(res.content) as { agentId: string };
    wave1Ids.push(parsed.agentId);
  }
  assert.equal(wave1Ids.length, 6);

  // 3. 7th concurrent open subagent is blocked by max_threads = 6.
  const seventhBlocked = await invoke(SPAWN_AGENT_TOOL, {
    title: 'Slice 7 Overflow',
    message: 'Should require slot release first.',
  });
  assert.equal(seventhBlocked.is_error, true);
  assert.equal((JSON.parse(seventhBlocked.content) as { code: string }).code, 'max_threads_reached');

  // 4. Wait for all 6 Wave-1 subagents.
  const waitWave1 = await invoke(WAIT_AGENT_TOOL, { ids: wave1Ids });
  assert.equal(waitWave1.is_error, false, waitWave1.content);
  const waitPayload = JSON.parse(waitWave1.content) as {
    timedOut: boolean;
    interruptedByUserInput: boolean;
    agents: { agentId: string; status: string; output: string; modelCalls: number }[];
  };
  assert.equal(waitPayload.timedOut, false);
  assert.equal(waitPayload.interruptedByUserInput, false);
  assert.equal(waitPayload.agents.length, 6);
  for (let i = 0; i < 6; i++) {
    assert.equal(waitPayload.agents[i]?.status, 'completed');
    assert.equal(waitPayload.agents[i]?.output, `Extracted summary for Slice ${i + 1}`);
    assert.equal(waitPayload.agents[i]?.modelCalls, 1);

    // Verify explorer tool stripping & parallelToolCalls=true on actual model request!
    const childTransport = capturedTransports.get(wave1Ids[i]!);
    assert.ok(childTransport && childTransport.requests.length === 1);
    const firstReq = childTransport.requests[0]!;
    const offeredToolNames = firstReq.tools.map(tool => tool.name);
    assert.equal(offeredToolNames.includes('research_apply_patch'), false, 'explorer must not offer research_apply_patch');
    assert.equal(offeredToolNames.includes(SPAWN_AGENT_TOOL), false, 'subagent must not offer research_spawn_agent');
    assert.equal(firstReq.parallelToolCalls, true, 'parallelToolCalls must be enabled when transport supports parallelTools');
  }

  // 5. Close Wave 1 to free slots, then spawn Wave 2 (Slice 7) and follow up with send_input!
  const closeOut = await invoke(CLOSE_AGENT_TOOL, { ids: wave1Ids });
  assert.equal(closeOut.is_error, false);
  assert.equal((JSON.parse(closeOut.content) as { openSlotsUsed: number }).openSlotsUsed, 0);

  const wave2Spawn = await invoke(SPAWN_AGENT_TOOL, {
    title: 'Slice 7',
    message: 'Initial pass on chapter 7.',
  });
  assert.equal(wave2Spawn.is_error, false);
  const wave2Id = (JSON.parse(wave2Spawn.content) as { agentId: string }).agentId;
  await invoke(WAIT_AGENT_TOOL, { ids: [wave2Id] });

  // Send follow-up turn via research_send_input on preserved subagent context.
  const followUpOut = await invoke(SEND_INPUT_TOOL, {
    agentId: wave2Id,
    message: 'Clarify equation (7.4) derivation.',
  });
  assert.equal(followUpOut.is_error, false, followUpOut.content);
  assert.equal((JSON.parse(followUpOut.content) as { delivery: string }).delivery, 'new_turn');

  const followUpWait = await invoke(WAIT_AGENT_TOOL, { ids: [wave2Id] });
  assert.equal(followUpWait.is_error, false);
  const wave2Transport = capturedTransports.get(wave2Id)!;
  assert.equal(wave2Transport.requests.length, 2, 'follow-up turn must reuse the same subagent conversation');
  assert.ok(
    JSON.stringify(wave2Transport.requests[1]?.messages).includes('Extracted summary for Slice 7'),
    'follow-up turn must carry prior turn assistant output in its history',
  );

  parent.releaseParent();
});

test('wait_agent timeout protection and parent cancellation cascading to running subagents', async t => {
  const harness = await createTempHarness(t);
  const store = harness.getStore();
  const sessions = harness.getSessions();
  const parent = await startActiveParentTurn(store, sessions);

  let childAborted = false;
  const tools = new SubagentTools({
    store,
    models: null,
    sessions,
    parentRecord: parent.parentRecord,
    host: 'General',
    baseInstructions: GENERAL,
    transportFactory: async () =>
      new ScriptedSubagentTransport(
        (_req, signal) =>
          new Promise<string>((_resolve, reject) => {
            signal?.addEventListener(
              'abort',
              () => {
                childAborted = true;
                try {
                  checkModelSignal(signal);
                } catch (err) {
                  reject(err);
                }
              },
              { once: true },
            );
          }),
      ),
  });

  const spawnRes = await tools.authorizeAndExecute({
    callId: randomUUID(),
    namespace: null,
    name: SPAWN_AGENT_TOOL,
    arguments: { title: 'Long Running Explorer', message: 'Deep analysis' },
    rawArgumentsJson: '{}',
  });
  const slowAgentId = (JSON.parse(spawnRes.content) as { agentId: string }).agentId;

  // 1. Timeout returns early with timedOut=true while leaving subagent running.
  const waitTimeoutRes = await tools.authorizeAndExecute({
    callId: randomUUID(),
    namespace: null,
    name: WAIT_AGENT_TOOL,
    arguments: { ids: [slowAgentId], timeoutMs: 1000n },
    rawArgumentsJson: '{}',
  });
  assert.equal(waitTimeoutRes.is_error, false);
  const parsedTimeout = JSON.parse(waitTimeoutRes.content) as {
    timedOut: boolean;
    agents: { status: string }[];
  };
  assert.equal(parsedTimeout.timedOut, true);
  assert.equal(parsedTimeout.agents[0]?.status, 'running');
  assert.equal(childAborted, false);

  // 2. Canceling the parent conversation task immediately cascade-cancels the running subagent.
  assert.equal(sessions.tasks().cancel(parent.parentId, parent.parentRunId), true);
  const childEntry = sessions.tasks().state.tasks.get(slowAgentId);
  if (childEntry !== undefined) {
    const obs = await childEntry.wait();
    assert.equal(obs.completion, 'Canceled');
  }
  assert.equal(childAborted, true);
});

test('subagent focus injects only location parameters (zero raw-text prompt copying) and subagent reads assigned pages via research_read_source', async t => {
  const harness = await createTempHarness(t);
  const pdfSha = 'c'.repeat(64);
  const providers =
    ContextSourceProviders.new(
      [
        {
          pluginId: 'sample_archive',
          packageKey: 'd'.repeat(64),
          contextSources: [
            {
              kind: 'folio',
              label: 'describe_label',
              labelCapability: 'sample.sources',
              descriptor: 'describe_attachment',
              descriptorCapability: 'sample.sources',
            },
          ],
        },
      ],
      async read => {
        const q = read.question as {
          question?: string;
          resource?: unknown;
          kind: string;
          resourceId: string;
          memberId: string;
        };
        if (q.question === 'label') {
          return {
            resource: q.resource,
            label: 'Reinforcement Learning: An Introduction',
          };
        }
        return {
          kind: q.kind,
          resourceId: q.resourceId,
          memberId: q.memberId,
          descriptor:
            q.resourceId === 'folio-rl' && q.memberId === 'att-rl-pdf'
              ? {
                  memberId: 'att-rl-pdf',
                  contentSha256: pdfSha,
                  title: 'Reinforcement Learning: An Introduction',
                }
              : null,
        };
      },
    ).providers ?? undefined;

  const store = harness.getStore().withContextSourceProviders(providers);
  store.installDoclingPreparation(
    DoclingPreparation.withParser({
      async parse() {
        throw new Error('saved parse must be reused without invoking live parser');
      },
    }),
  );
  const sessions = harness.getSessions();

  {
    const guard = await store.connection();
    try {
      await guard.raw.run(
        "INSERT OR IGNORE INTO content_objects(sha256, relative_path, mime_type, byte_size, created_at) VALUES (?1, ?1, 'application/pdf', 1024, 'now')",
        [pdfSha],
      );
      await saveParseResponse(guard.raw, {
        itemId: 'folio-rl',
        attachmentId: 'att-rl-pdf',
        contentSha256: pdfSha,
        serviceBaseUrl: 'fixture',
        doclingStatus: 'success',
        parseStatus: 'success',
        jsonContent: {
          pages: {
            '1': { page_no: 1n },
            '2': { page_no: 2n },
            '3': { page_no: 3n },
          },
          body: {
            children: [
              { $ref: '#/texts/0' },
              { $ref: '#/texts/1' },
              { $ref: '#/texts/2' },
            ],
          },
          texts: [
            { self_ref: '#/texts/0', label: 'text', text: 'Chapter 1: Preface and Tic-Tac-Toe', prov: [{ page_no: 1n }] },
            { self_ref: '#/texts/1', label: 'text', text: 'Chapter 2: Multi-armed Bandits and UCB', prov: [{ page_no: 2n }] },
            { self_ref: '#/texts/2', label: 'text', text: 'Chapter 3: Finite Markov Decision Processes', prov: [{ page_no: 3n }] },
            { self_ref: '#/texts/3', label: 'formula', text: '', orig: 'v_*(s) = max_a q_*(s, a)   (3.19)', prov: [{ page_no: 3n }] },
          ],
        },
        rawResponse: { status: 'success' },
        errorMessage: null,
        processingTimeSeconds: null,
      });
    } finally {
      await guard.close();
    }
  }

  const parentId = randomUUID();
  {
    const guard = await store.sharedAgentConnection().lock();
    try {
      await guard.raw.run('INSERT INTO agent_conversations(id, title, archived) VALUES (?1, ?2, 0)', [
        parentId,
        'PDF Slice Parent',
      ]);
    } finally {
      await guard.close();
    }
  }
  const pdfInput: SubmissionInput = {
    ...makeBaseInput('Read RL textbook slices'),
    context: [
      {
        sourceId: 'folio-source-rl',
        kind: 'folio',
        resourceId: 'folio-rl',
        revision: pdfSha,
        anchor: JSON.stringify({
          content: 'resourceGrant',
          resource: { kind: 'folio', resourceId: 'folio-rl', attachmentId: 'att-rl-pdf', pageIndex: null },
        }),
        text: JSON.stringify({ label: 'Reinforcement Learning: An Introduction' }),
      },
    ],
  };
  const parentRecord = await SqliteSubmissionStore.forApp(store).put(
    parentId,
    randomUUID(),
    pdfInput,
  );
  let releaseParent!: () => void;
  const holdPromise = new Promise<void>(resolve => {
    releaseParent = resolve;
  });
  sessions.tasks().start(parentId, async signal => {
    await Promise.race([
      holdPromise,
      new Promise<void>(resolve => {
        if (signal.isCancelled()) {
          resolve();
          return;
        }
        signal.signalOwner.signal.addEventListener('abort', () => resolve(), { once: true });
      }),
    ]);
  });
  t.after(() => releaseParent());

  let seenInitialChildPrompt = '';
  let seenToolResultText = '';
  let seenChildToolNames: string[] = [];
  let useEighteenParallelReads = false;
  const tools = new SubagentTools({
    store,
    models: null,
    sessions,
    parentRecord,
    host: 'General',
    baseInstructions: GENERAL,
    transportFactory: async () => {
      let attempt = 0;
      const emitEighteen = useEighteenParallelReads;
      class ToolCallingSubagentTransport extends ModelTransport {
        override capabilities(): ModelCapabilities {
          return { vision: false, tools: true, parallelTools: true, reasoningEfforts: [] };
        }
        override async start(req: ModelRequest, signal?: AbortSignal): Promise<ModelStream> {
          checkModelSignal(signal);
          attempt += 1;
          seenChildToolNames = req.tools.map(tool => tool.name);
          if (attempt === 1) {
            seenInitialChildPrompt = req.messages
              .filter(m => m.kind === 'user')
              .flatMap(m => (m.kind === 'user' ? m.content : []))
              .map(part => (part.kind === 'text' ? part.text : ''))
              .join('\n');
            const callCount = emitEighteen ? 18 : 1;
            const callEvents: ModelStreamEvent[] = [];
            for (let i = 0; i < callCount; i++) {
              const cid = `read-ch-slice-${i}`;
              callEvents.push(
                { kind: 'toolCallStarted', callId: cid, name: 'research_read_source' },
                {
                  kind: 'toolArgumentsDelta',
                  callId: cid,
                  delta: JSON.stringify({
                    fileId: 'att-rl-pdf',
                    view: 'text',
                    startPage: 2,
                    endPage: 3,
                    startChar: 0,
                    maxChars: 8000,
                  }),
                },
                { kind: 'toolCallCompleted', callId: cid },
              );
            }
            let events: ModelStreamEvent[] = [
              { kind: 'started', responseId: randomUUID(), actualModel: structuredClone(req.model) },
              ...callEvents,
              { kind: 'completed', reason: 'toolCalls', endTurn: null },
            ];
            return {
              async next() {
                return events.shift() ?? null;
              },
              async [Symbol.asyncDispose]() {
                events = [];
              },
            } as ModelStream;
          }
          seenToolResultText = JSON.stringify(req.messages);
          let events: ModelStreamEvent[] = [
            { kind: 'started', responseId: randomUUID(), actualModel: structuredClone(req.model) },
            { kind: 'textDelta', text: 'Read pages 2-3 via research_read_source tool call.' },
            { kind: 'completed', reason: 'stop', endTurn: null },
          ];
          return {
            async next() {
              return events.shift() ?? null;
            },
            async [Symbol.asyncDispose]() {
              events = [];
            },
          } as ModelStream;
        }
      }
      return new ToolCallingSubagentTransport();
    },
  });

  const spawnRes = await tools.authorizeAndExecute({
    callId: randomUUID(),
    namespace: null,
    name: SPAWN_AGENT_TOOL,
    arguments: {
      title: 'Explorer pp. 2-3',
      message: 'Extract concepts and equations from pages 2-3.',
      agentType: 'explorer',
      focus: {
        fileId: 'att-rl-pdf',
        startPage: 2n,
        endPage: 3n,
      },
    },
    rawArgumentsJson: '{}',
  });
  assert.equal(spawnRes.is_error, false, `Unexpected spawn error: ${spawnRes.content}`);
  const childId = (JSON.parse(spawnRes.content) as { agentId: string }).agentId;

  const waitRes = await tools.authorizeAndExecute({
    callId: randomUUID(),
    namespace: null,
    name: WAIT_AGENT_TOOL,
    arguments: { ids: [childId] },
    rawArgumentsJson: '{}',
  });
  assert.equal(waitRes.is_error, false);
  // Prompt contains ONLY the compact location header, zero copied source text!
  assert.match(seenInitialChildPrompt, /\[Assigned Source Location:.*fileId="att-rl-pdf".*startPage=2 \| endPage=3/);
  assert.doesNotMatch(seenInitialChildPrompt, /<authorized_source_slice/);
  assert.doesNotMatch(seenInitialChildPrompt, /Multi-armed Bandits and UCB/);
  assert.doesNotMatch(seenInitialChildPrompt, /Finite Markov Decision Processes/);
  // Subagent read pages 2-3 + formula itself through research_read_source tool call!
  assert.match(seenToolResultText, /Multi-armed Bandits and UCB/);
  assert.match(seenToolResultText, /Finite Markov Decision Processes/);
  assert.match(seenToolResultText, /\[formula #\/texts\/3\] v_\*\(s\) = max_a q_\*\(s, a\) \(3\.19\)/);
  assert.doesNotMatch(seenToolResultText, /Preface and Tic-Tac-Toe/);
  assert.ok(!seenChildToolNames.includes('research_apply_patch'));

  // Worker subagent focused on a PDF chapter location can emit >16 parallel research_read_source windows in one turn without BudgetExceeded AND keeps research_apply_patch enabled while blocking nested spawning.
  useEighteenParallelReads = true;
  const workerSpawnRes = await tools.authorizeAndExecute({
    callId: randomUUID(),
    namespace: null,
    name: SPAWN_AGENT_TOOL,
    arguments: {
      title: 'Worker Chapter 3',
      message: 'Author unit-ch03.json from pages 2-3.',
      agentType: 'worker',
      focus: {
        fileId: 'att-rl-pdf',
        startPage: 2n,
        endPage: 3n,
      },
    },
    rawArgumentsJson: '{}',
  });
  assert.equal(workerSpawnRes.is_error, false, `Unexpected worker spawn error: ${workerSpawnRes.content}`);
  const workerChildId = (JSON.parse(workerSpawnRes.content) as { agentId: string }).agentId;
  const workerWaitRes = await tools.authorizeAndExecute({
    callId: randomUUID(),
    namespace: null,
    name: WAIT_AGENT_TOOL,
    arguments: { ids: [workerChildId] },
    rawArgumentsJson: '{}',
  });
  assert.equal(workerWaitRes.is_error, false);
  const workerWaitJson = JSON.parse(workerWaitRes.content) as { agents: { status: string }[] };
  assert.equal(workerWaitJson.agents[0]?.status, 'completed', `18 parallel reads must succeed without BudgetExceeded: ${workerWaitRes.content}`);
  assert.ok(seenChildToolNames.includes('research_apply_patch'));
  assert.ok(seenChildToolNames.includes('research_read_file'));
  assert.ok(seenChildToolNames.includes('research_read_source'));
  assert.ok(!seenChildToolNames.includes(SPAWN_AGENT_TOOL));
});
