import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {sources} from '../../src/app/core-sources.mts';
import {isSupportedAiTask} from '../../src/ai/commands.mts';
import {JsonCredentialStore} from '../../src/ai/credential.mts';
import {AiError} from '../../src/ai/error.mts';
import type {AiRun} from '../../src/ai/model.mts';
import {CancellationSignal} from '../../src/ai/provider/cancellation.mts';
import {executeRun} from '../../src/ai/run-manager.mts';
import {usesSharedAgentCompatibility} from '../../src/ai/run-repository.mts';
import {beginStage, completeStage, finishRunGuarded, requestCancel} from '../../src/ai/run-state-repository.mts';
import {aiTaskRegistry, AiTaskRegistry, registerAiTask} from '../../src/ai/task-registry.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {NodeApplicationHandle} from '../../src/runtime/app-handle.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';

function sampleRun(id: string, taskKind: string): AiRun {
  return {
    id,
    taskKind,
    status: 'queued',
    providerId: 'fixture-generation',
    modelId: 'fixture-model',
    reasoningEffort: null,
    pipelineVersion: 'v1',
    promptVersion: 'v1',
    outputSchemaVersion: 1n,
    userGoal: 'g'.repeat(3000),
    scopeHash: '0'.repeat(64),
    inputItemCount: 0n,
    maxInputTokens: 1000n,
    maxOutputTokens: 100n,
    timeoutMs: 5000n,
    cloudConsentVersion: null,
    cloudConsentedAt: null,
    cancelRequested: false,
    inputTokens: null,
    outputTokens: null,
    cacheHitTokens: null,
    cacheMissTokens: null,
    errorCode: null,
    errorMessage: null,
    createdAt: '2026-12-09T00:00:00.000Z',
    startedAt: null,
    finishedAt: null,
    updatedAt: '2026-12-09T00:00:00.000Z',
    scopeItems: [],
    stages: [],
    overviewRetry: null,
    overviewProfile: null,
    suggestionCandidateKind: null,
    matrixSynthesisContext: null,
    sharedConversationId: null,
    sharedRequestId: null,
    sharedTurnId: null,
    sharedTurnOutcome: null,
    sharedCandidateId: null,
    sharedTerminalStatus: null,
  };
}

function testApp(root: string): NodeApplicationHandle {
  return new NodeApplicationHandle({
    identifier: 'com.bowenxu.research-assistant',
    version: '0.8.0',
    isDebugBuild: false,
    usesDevelopmentData: false,
    paths: {
      data: join(root, 'data'),
      configuration: join(root, 'configuration'),
      cache: join(root, 'cache'),
      home: root,
      resources: join(root, 'resources'),
      development: root,
    },
    runtimeEvents: new RuntimeEvents(() => undefined),
  });
}

const sequence = {load: () => 0n, fetchAdd: () => 0n};

test('AiTaskRegistry validates task kind shape and dispatches registered tasks', async t => {
  const parent = resolve('.tmp/ai-task-registry'); await mkdir(parent, {recursive: true});
  const root = await mkdtemp(join(parent, 'unit-')); t.after(() => rm(root, {recursive: true, force: true}));
  const registry = new AiTaskRegistry();
  for (const badKind of ['', 'bad kind', '1invalid']) {
    assert.throws(() => registry.register({
      taskKind: badKind,
      usesSharedAgentCompatibility: false,
      execute: async () => undefined,
    }), (cause: unknown) => cause instanceof AiError && cause.kind === 'InvalidInput');
  }
  const executed: string[] = [];
  registry.register({
    taskKind: 'specimen:analyze',
    usesSharedAgentCompatibility: true,
    execute: async (_app, _store, _credentials, run) => {executed.push(run.id);},
  });
  assert.equal(registry.has('specimen:analyze'), true);
  assert.equal(registry.usesSharedAgentCompatibility('specimen:analyze'), true);
  assert.deepEqual(registry.kinds(), ['specimen:analyze']);

  const app = testApp(root);
  const credentials = JsonCredentialStore.fromPath(join(root, 'configuration/credentials.json'));
  const unavailableStore = {} as AppStore;
  await executeRun(app, unavailableStore, credentials, sampleRun('run-1', 'specimen:analyze'), new CancellationSignal(), sequence, registry);
  assert.deepEqual(executed, ['run-1']);
  await assert.rejects(
    executeRun(app, unavailableStore, credentials, sampleRun('run-2', 'unregistered:task'), new CancellationSignal(), sequence, registry),
    (cause: unknown) => cause instanceof AiError && cause.kind === 'InvalidInput' && cause.message === '当前里程碑尚不支持执行该 AI 任务',
  );
});

test('registerAiTask dynamically exposes custom task kinds across support and compatibility queries', () => {
  const kind = 'specimen:dynamic';
  assert.equal(isSupportedAiTask(kind), false);
  assert.equal(usesSharedAgentCompatibility(kind), false);
  registerAiTask({taskKind: kind, usesSharedAgentCompatibility: true, execute: async () => undefined});
  try {
    assert.equal(isSupportedAiTask(kind), true);
    assert.equal(usesSharedAgentCompatibility(kind), true);
  } finally {
    aiTaskRegistry.unregister(kind);
  }
  assert.equal(isSupportedAiTask(kind), false);
  assert.equal(usesSharedAgentCompatibility(kind), false);
});

test('custom registered AI tasks and custom stage kinds run end-to-end on real AppStore', async t => {
  const parent = resolve('.tmp/ai-task-registry'); await mkdir(parent, {recursive: true});
  const root = await mkdtemp(join(parent, 'store-')); t.after(() => rm(root, {recursive: true, force: true}));
  using projection = await openNoteProjectionRuntime();
  const store = await AppStore.openWithPaths(
    {dataDirectory: join(root, 'data'), agentConfigurationDirectory: join(root, 'configuration')},
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: projection}),
  );
  const app = testApp(root);
  const credentials = JsonCredentialStore.fromPath(join(root, 'configuration/ai-credentials.json'));
  const taskKind = 'specimen:analyze';
  const stageKind = 'custom_stage:v1';
  const registry = new AiTaskRegistry();
  registry.register({
    taskKind,
    usesSharedAgentCompatibility: false,
    execute: async (_app, targetStore, _credentials, run) => {
      const stageId = await targetStore.query(db => beginStage(db, run.id, stageKind, 'a'.repeat(64)));
      await targetStore.query(db => completeStage(db, stageId, {
        outputHash: 'b'.repeat(64),
        inputTokens: 12n,
        outputTokens: 34n,
        durationMs: 5n,
      }));
      await targetStore.blocking(async owner => {
        await using guard = await owner.connection();
        await finishRunGuarded(guard, run.id, 'partial', 'custom_done', '完成自定义阶段', [12n, 34n, 0n, 0n]);
      });
    },
  });

  try {
    await store.query(async db => {
      await db.run(
        "insert into ai_runs(id,task_kind,status,provider_id,model_id,pipeline_version,prompt_version,output_schema_version,user_goal,scope_hash,input_item_count,max_input_tokens,max_output_tokens,timeout_ms,created_at,updated_at) values('custom-run-1',?1,'queued','fixture-generation','fixture-model','v1','v1',1,?2,?3,0,1000,100,5000,'now','now')",
        [taskKind, 'g'.repeat(3000), '0'.repeat(64)],
      );
      await assert.rejects(
        beginStage(db, 'custom-run-1', 'failed', null),
        (cause: unknown) => cause instanceof AiError && cause.kind === 'InvalidInput',
      );
      await assert.rejects(
        beginStage(db, 'custom-run-1', 'bad stage', null),
        (cause: unknown) => cause instanceof AiError && cause.kind === 'InvalidInput',
      );
    });

    await executeRun(app, store, credentials, sampleRun('custom-run-1', taskKind), new CancellationSignal(), sequence, registry);

    await store.query(async db => {
      const run = await db.get("select task_kind, status, error_code, length(cast(user_goal as blob)) as goal_bytes from core_ai_runs_v1 where id='custom-run-1'") as {
        task_kind: string; status: string; error_code: string; goal_bytes: number | bigint;
      };
      assert.equal(run.task_kind, taskKind);
      assert.equal(run.status, 'partial');
      assert.equal(run.error_code, 'custom_done');
      assert.equal(Number(run.goal_bytes), 3000);
      const stage = await db.get("select stage_kind, status from core_ai_run_stages_v1 where run_id='custom-run-1'") as {
        stage_kind: string; status: string;
      };
      assert.equal(stage.stage_kind, stageKind);
      assert.equal(stage.status, 'succeeded');

      // requestCancel returns false once terminal without rejecting custom active checks on a new active stage
      assert.equal(await requestCancel(db, 'custom-run-1'), false);
      await db.run(
        "insert into ai_runs(id,task_kind,status,provider_id,model_id,pipeline_version,prompt_version,output_schema_version,user_goal,scope_hash,input_item_count,max_input_tokens,max_output_tokens,timeout_ms,created_at,updated_at) values('custom-run-2',?1,?2,'fixture-generation','fixture-model','v1','v1',1,'',?3,0,1000,100,5000,'now','now')",
        [taskKind, stageKind, '0'.repeat(64)],
      );
      assert.equal(await requestCancel(db, 'custom-run-2'), true);
    });
  } finally {
    await store.sharedAgentConnection().close();
  }
});
