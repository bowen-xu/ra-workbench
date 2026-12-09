// Packages declare `agent.aiTasks` for Core's AI execution ledger (plan 6.5b).
// Core checks the declaration at startup, gives uniquely claimed kinds to
// their providing package, and dispatches `executeRun` through prepare ->
// generation -> commit with plugin SQL isolated from Core transactions.
import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import type {PluginDataOperation} from '@research-assistant/workbench-backend-sdk/plugin-data';
import {AiTaskSpecDraftSerde} from '@research-assistant/workbench-backend-sdk/generation';
import {decodeAgentTools} from '../../src/plugin-data/agent-tools.mts';
import {decodeAiTasks, type PluginAiTask} from '../../src/plugin-data/ai-tasks.mts';
import {PluginDeclaredError} from '../../src/plugin-data/errors.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {attachPluginData, DIRECTORY_VARIABLE, type RuntimePluginPlatform} from '../../src/app/runtime-plugins.mts';
import {sources} from '../../src/app/core-sources.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {NodeApplicationHandle} from '../../src/runtime/app-handle.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {getAiRun, isSupportedAiTask, previewAiTask, startAiRun} from '../../src/ai/commands.mts';
import {listRuns} from '../../src/ai/run-repository.mts';
import {JsonCredentialStore} from '../../src/ai/credential.mts';
import {AiCommandError, AiError} from '../../src/ai/error.mts';
import type {AiRun, AiTaskSpecDraft} from '../../src/ai/model.mts';
import {CancellationSignal} from '../../src/ai/provider/cancellation.mts';
import {AiRunManager, executeRun} from '../../src/ai/run-manager.mts';
import {AiTaskProviders, mapPluginTaskFailure, parseAiTaskCommitResult, parseAiTaskPrompt, serializeRunForPlugin} from '../../src/ai/task-providers.mts';
import {fixture, sdk, writePackage, type Fixture, type Statement} from './plugin-data-fixture.mts';

const ID = 'sample-ai-tasks';
const CAPABILITY = 'sample.tasks';
const TASK_KIND = 'specimen:classify';
const OPERATIONS: readonly PluginDataOperation[] = [
  {name: 'prepare_specimen', capability: CAPABILITY, access: 'read'},
  {name: 'commit_specimen', capability: CAPABILITY, access: 'write'},
];
const MIGRATIONS = [
  'create table sample_ai_tasks__items (id text primary key, label text not null);',
  'create table sample_ai_tasks__results (run_id text primary key, model_id text not null, raw_content text not null);',
];
const STATEMENTS: Record<string, Statement> = {
  put_item: ['write', 'insert into sample_ai_tasks__items (id, label) values (?1, ?2)', [['text', false], ['text', false]], []],
  read_item: ['read', 'select id, label from sample_ai_tasks__items where id = ?1', [['text', false]], [['text', false], ['text', false]]],
  save_result: ['write', 'insert into sample_ai_tasks__results (run_id, model_id, raw_content) values (?1, ?2, ?3)', [['text', false], ['text', false], ['text', false]], []],
  list_results: ['read', 'select run_id, model_id, raw_content from sample_ai_tasks__results order by run_id', [], [['text', false], ['text', false], ['text', false]]],
};
const BACKEND = `#!/usr/bin/env node
import {serveBackend, BackendFailure} from ${JSON.stringify(sdk)};
const text = value => ({kind: 'text', value});
await serveBackend({
  async seed_item({payload, write}) {
    await write('put_item', [text(payload.id), text(payload.label)]);
    return {ok: true};
  },
  async prepare_specimen({payload, read}) {
    const run = payload.run;
    if (run.userGoal === 'fail-prepare') throw new BackendFailure('missing_specimen', 'missing specimen record');
    const rows = await read('read_item', [text(run.userGoal)]);
    if (rows.length === 0) throw new BackendFailure('not_found', 'specimen not found');
    const label = rows[0][1].value;
    return {
      messages: [
        {role: 'system', content: 'Classify the specimen JSON object cleanly.'},
        {role: 'user', content: \`Specimen \${rows[0][0].value}: \${label} (tokens=\${run.maxOutputTokens})\`},
      ],
    };
  },
  async commit_specimen({payload, write}) {
    await write('save_result', [text(payload.run.id), text(payload.response.modelId), text(payload.response.content)]);
    return {status: 'needs_review'};
  },
  async read_results({read}) {
    return {rows: (await read('list_results')).map(([runId, modelId, rawContent]) => ({runId: runId.value, modelId: modelId.value, rawContent: rawContent.value}))};
  },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;

function sampleRun(id: string, taskKind: string, userGoal: string): AiRun {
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
    userGoal,
    scopeHash: '1'.repeat(64),
    inputItemCount: 1n,
    maxInputTokens: 1000n,
    maxOutputTokens: 128n,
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
    scopeItems: [{
      id: 'scope-1',
      ordinal: 0n,
      itemKind: 'specimen',
      objectId: 'sp-1',
      parentObjectId: null,
      contentSha256: null,
      objectRevision: 2n,
      snapshotHash: '2'.repeat(64),
      createdAt: '2026-12-09T00:00:00.000Z',
    }],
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

async function launch(f: Fixture): Promise<{store: AppStore; pluginData: PluginDataService; declarations: readonly {readonly pluginId: string; readonly packageKey: string}[]; reports: readonly string[]}> {
  const runtime = await openNoteProjectionRuntime(), reports: string[] = [];
  const platform = {
    protocol: {handle() {}},
    resourceDirectory: async () => '/synthetic/unopened/resources',
    appDataDirectory: async () => '/synthetic/unopened/data',
    resolveAsset: async () => null,
    configuredHeaders: undefined,
    report(message: string) {reports.push(message);},
  } as unknown as RuntimePluginPlatform;
  const catalog = new RuntimePluginCatalog(process.env[DIRECTORY_VARIABLE] ?? null);
  const app = {platform, catalog, pluginData: new PluginDataService(catalog)};
  const attached = await attachPluginData(app, {...sources(), noteProjectionRuntime: runtime});
  const pluginData = (await Promise.all((await catalog.discover()).packages.map(package_ => app.pluginData.declaration(package_.packageKey))))
    .filter(data => data !== undefined);
  const store = await AppStore.openWithPaths(
    {dataDirectory: f.data, agentConfigurationDirectory: join(f.root, 'configuration')},
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...attached, pluginData}),
  );
  app.pluginData.attach(store);
  f.closers.push(async () => {
    await app.pluginData.shutdown();
    await store.sharedAgentConnection().close();
    await catalog[Symbol.asyncDispose]();
    runtime.close();
  });
  return {store, pluginData: app.pluginData, declarations: pluginData, reports};
}

function pluginDirectory(t: TestContext, f: Fixture): void {
  const prior = process.env[DIRECTORY_VARIABLE];
  process.env[DIRECTORY_VARIABLE] = f.packages;
  t.after(() => {
    if (prior === undefined) delete process.env[DIRECTORY_VARIABLE];
    else process.env[DIRECTORY_VARIABLE] = prior;
  });
}

async function packageWithAiTasks(
  f: Fixture,
  id: string,
  tasks: readonly {readonly kind: string; readonly stages?: {readonly prepare?: string; readonly commit?: string}}[],
): Promise<void> {
  await writePackage(join(f.packages, id), id, id === ID ? MIGRATIONS : [], {
    capability: CAPABILITY,
    agent: {
      aiTasks: tasks.map(task => ({
        kind: task.kind,
        prepare: 'prepare_specimen',
        commit: 'commit_specimen',
        ...(task.stages === undefined ? {} : {stages: task.stages}),
      })),
    },
    backend: BACKEND,
    statements: id === ID ? STATEMENTS : {},
    operations: [
      ['seed_item', 'write'],
      ['prepare_specimen', 'read'],
      ['commit_specimen', 'write'],
      ['read_results', 'read'],
    ],
  });
}

test('decodeAiTasks validates task kinds, operations, and stages strictly', () => {
  const field = (value: unknown, operations: readonly PluginDataOperation[] = OPERATIONS, backend = true): string => {
    try {decodeAiTasks(value, operations, backend, name => {throw new Error(name);}); return 'accepted';}
    catch (cause) {return (cause as Error).message;}
  };

  assert.deepEqual(decodeAiTasks(undefined, [], false, () => assert.fail('nothing to reject')), []);
  assert.deepEqual(
    decodeAiTasks([{kind: TASK_KIND, prepare: 'prepare_specimen', commit: 'commit_specimen'}], OPERATIONS, true, () => assert.fail('valid declaration')),
    [{
      kind: TASK_KIND,
      prepare: {operation: 'prepare_specimen', capability: CAPABILITY},
      commit: {operation: 'commit_specimen', capability: CAPABILITY},
      stages: {prepare: 'preparing', commit: 'committing'},
    }],
  );
  assert.deepEqual(
    decodeAiTasks([{
      kind: TASK_KIND,
      prepare: 'prepare_specimen',
      commit: 'commit_specimen',
      stages: {prepare: 'specimen_prepare:v1', commit: 'specimen_commit:v1'},
    }], OPERATIONS, true, () => assert.fail('valid custom stages')),
    [{
      kind: TASK_KIND,
      prepare: {operation: 'prepare_specimen', capability: CAPABILITY},
      commit: {operation: 'commit_specimen', capability: CAPABILITY},
      stages: {prepare: 'specimen_prepare:v1', commit: 'specimen_commit:v1'},
    }],
  );
  // agent section accepts aiTasks alongside tools/submissionKinds/contextSources/mcp.
  assert.deepEqual(decodeAgentTools({aiTasks: [{kind: TASK_KIND, prepare: 'prepare_specimen', commit: 'commit_specimen'}]}, OPERATIONS, true, () => assert.fail('aiTasks section is allowed')), []);

  assert.deepEqual(
    [field(null), field([]), field(Array.from({length: 33}, () => ({kind: TASK_KIND, prepare: 'prepare_specimen', commit: 'commit_specimen'}))), field([{kind: TASK_KIND, prepare: 'prepare_specimen', commit: 'commit_specimen'}], OPERATIONS, false)],
    ['agent.aiTasks', 'agent.aiTasks', 'agent.aiTasks', 'agent.aiTasks'],
  );
  assert.deepEqual(
    [
      field([{kind: '1bad', prepare: 'prepare_specimen', commit: 'commit_specimen'}]),
      field([{kind: TASK_KIND, prepare: 'prepare_specimen', commit: 'commit_specimen'}, {kind: TASK_KIND, prepare: 'prepare_specimen', commit: 'commit_specimen'}]),
      field([{kind: TASK_KIND, prepare: 'commit_specimen', commit: 'commit_specimen'}]),
      field([{kind: TASK_KIND, prepare: 'prepare_specimen', commit: 'prepare_specimen'}]),
      field([{kind: TASK_KIND, prepare: 'prepare_specimen', commit: 'commit_specimen', stages: {prepare: 'running'}}]),
      field([{kind: TASK_KIND, prepare: 'prepare_specimen', commit: 'commit_specimen', stages: {commit: 'completed'}}]),
    ],
    [
      'agent.aiTasks[0].kind',
      'agent.aiTasks[1].kind',
      'agent.aiTasks[0].prepare',
      'agent.aiTasks[0].commit',
      'agent.aiTasks[0].stages.prepare',
      'agent.aiTasks[0].stages.commit',
    ],
  );
});

test('AiTaskProviders converts bigint fields for ordinary JSON transport, validates results, and resolves unique claims', () => {
  const sampleTask: PluginAiTask = {
    kind: TASK_KIND,
    prepare: {operation: 'prepare_specimen', capability: CAPABILITY},
    commit: {operation: 'commit_specimen', capability: CAPABILITY},
    stages: {prepare: 'preparing', commit: 'committing'},
  };
  const secondTask: PluginAiTask = {...sampleTask, kind: 'specimen:summarize'};
  const idle = async () => assert.fail('unused');
  assert.equal(AiTaskProviders.new([], idle).providers, null);

  const resolution = AiTaskProviders.new([
    {pluginId: 'alpha', packageKey: 'a'.repeat(64), aiTasks: [sampleTask]},
    {pluginId: 'beta', packageKey: 'b'.repeat(64), aiTasks: [sampleTask, secondTask]},
  ], idle);
  assert.deepEqual(resolution.conflicts, [TASK_KIND]);
  assert.equal(resolution.providers?.provider(TASK_KIND), null);
  assert.equal(resolution.providers?.provider('specimen:summarize')?.pluginId, 'beta');

  const serialized = serializeRunForPlugin(sampleRun('run-json-1', TASK_KIND, 'sp-1')) as Record<string, unknown>;
  assert.equal(serialized.outputSchemaVersion, 1);
  assert.equal(serialized.maxOutputTokens, 128);
  assert.doesNotThrow(() => JSON.stringify(serialized));

  assert.throws(() => parseAiTaskPrompt({messages: []}), (cause: unknown) => cause instanceof AiError && cause.kind === 'InvalidInput');
  assert.throws(() => parseAiTaskPrompt({messages: [{role: 'tool', content: 'hi'}]}), (cause: unknown) => cause instanceof AiError && cause.kind === 'InvalidInput');
  assert.throws(() => parseAiTaskCommitResult({status: 'failed'}), (cause: unknown) => cause instanceof AiError && cause.kind === 'InvalidInput');
  assert.ok(mapPluginTaskFailure(new PluginDeclaredError('missing_specimen', 'missing specimen record', {})) instanceof AiError);
});

test('attachPluginData detects multi-provider AI task conflicts while executing uniquely claimed plugin tasks end-to-end', async t => {
  const f = await fixture(t);
  await packageWithAiTasks(f, ID, [{kind: TASK_KIND, stages: {prepare: 'specimen_prepare:v1', commit: 'specimen_commit:v1'}}]);
  await packageWithAiTasks(f, 'sample-twins', [{kind: TASK_KIND}, {kind: 'specimen:summarize'}]);
  pluginDirectory(t, f);

  const h = await launch(f);
  assert.equal(h.store.aiTasks()?.provider(TASK_KIND), null);
  assert.equal(h.store.aiTasks()?.provider('specimen:summarize')?.pluginId, 'sample-twins');
  assert.equal(isSupportedAiTask(TASK_KIND, h.store), false);
  assert.equal(isSupportedAiTask('specimen:summarize', h.store), true);
  assert.equal(h.store.withAiTasks(undefined).aiTasks(), null);
  assert.deepEqual(h.reports, [`AI 任务有多个提供方，这些任务没有提供方：${TASK_KIND}`]);
});

test('executeRun drives a plugin-declared agent.aiTasks workflow end-to-end and isolates backend writes from Core transactions', async t => {
  const f = await fixture(t);
  await packageWithAiTasks(f, ID, [{kind: TASK_KIND, stages: {prepare: 'specimen_prepare:v1', commit: 'specimen_commit:v1'}}]);
  pluginDirectory(t, f);

  const h = await launch(f);
  const providers = h.store.aiTasks();
  assert.ok(providers !== null);
  assert.equal(isSupportedAiTask(TASK_KIND, h.store), true);
  assert.deepEqual(h.reports, []);

  const pkg = h.declarations.find(d => d.pluginId === ID)!;
  await h.pluginData.run({
    packageKey: pkg.packageKey,
    capability: CAPABILITY,
    operation: 'seed_item',
    requestId: 'seed-sp-1',
    payload: {id: 'sp-1', label: 'Alpha specimen'},
  });

  const app = testApp(f.root);
  const credentials = JsonCredentialStore.fromPath(join(f.root, 'configuration/ai-credentials.json'));
  const sequence = {load: () => 0n, fetchAdd: () => 0n};

  // Run 1: happy path through prepare -> fixture-generation -> commit.
  await h.store.query(db => db.run(
    "insert into ai_runs(id,task_kind,status,provider_id,model_id,pipeline_version,prompt_version,output_schema_version,user_goal,scope_hash,input_item_count,max_input_tokens,max_output_tokens,timeout_ms,created_at,updated_at) values('plugin-run-1',?1,'queued','fixture-generation','fixture-model','v1','v1',1,'sp-1',?2,1,1000,128,5000,'2026-12-09T00:00:00.000Z','2026-12-09T00:00:00.000Z')",
    [TASK_KIND, '1'.repeat(64)],
  ));
  await executeRun(app, h.store, credentials, sampleRun('plugin-run-1', TASK_KIND, 'sp-1'), new CancellationSignal(), sequence);

  await h.store.query(async db => {
    const run = await db.get("select task_kind, status from core_ai_runs_v1 where id='plugin-run-1'") as {task_kind: string; status: string};
    assert.deepEqual(run, {task_kind: TASK_KIND, status: 'needs_review'});
    const stages = await db.all("select stage_kind, status from core_ai_run_stages_v1 where run_id='plugin-run-1' order by id") as {stage_kind: string; status: string}[];
    const kinds = stages.map(row => `${row.stage_kind}:${row.status}`).sort();
    assert.deepEqual(kinds, ['generating:succeeded', 'specimen_commit:v1:succeeded', 'specimen_prepare:v1:succeeded']);
  });

  const committed = await h.pluginData.run({
    packageKey: pkg.packageKey,
    capability: CAPABILITY,
    operation: 'read_results',
    payload: {},
  }) as {rows: readonly {runId: string; modelId: string; rawContent: string}[]};
  assert.equal(committed.rows.length, 1);
  assert.equal(committed.rows[0]!.runId, 'plugin-run-1');
  assert.equal(committed.rows[0]!.modelId, 'fixture-model');
  assert.ok(committed.rows[0]!.rawContent.length > 0);

  // Run 2: plugin backend declared failure during prepare marks prepare stage failed cleanly.
  await h.store.query(db => db.run(
    "insert into ai_runs(id,task_kind,status,provider_id,model_id,pipeline_version,prompt_version,output_schema_version,user_goal,scope_hash,input_item_count,max_input_tokens,max_output_tokens,timeout_ms,created_at,updated_at) values('plugin-run-fail',?1,'queued','fixture-generation','fixture-model','v1','v1',1,'fail-prepare',?2,1,1000,128,5000,'2026-12-09T00:00:00.000Z','2026-12-09T00:00:00.000Z')",
    [TASK_KIND, '1'.repeat(64)],
  ));
  await assert.rejects(
    executeRun(app, h.store, credentials, sampleRun('plugin-run-fail', TASK_KIND, 'fail-prepare'), new CancellationSignal(), sequence),
    (cause: unknown) => cause instanceof AiError && cause.kind === 'InvalidInput' && cause.message.includes('missing specimen record'),
  );
  await h.store.query(async db => {
    const stage = await db.get("select stage_kind, status, error_message from core_ai_run_stages_v1 where run_id='plugin-run-fail'") as {stage_kind: string; status: string; error_message: string};
    assert.equal(stage.stage_kind, 'specimen_prepare:v1');
    assert.equal(stage.status, 'failed');
    assert.match(stage.error_message, /missing specimen record/u);
  });
});

function decodePluginDraft(input: Record<string, unknown>): AiTaskSpecDraft {
  return AiTaskSpecDraftSerde.decode(new TextEncoder().encode(JSON.stringify(input)));
}

test('previewAiTask and startAiRun drive a plugin-declared task through public commands without domain sources', async t => {
  const f = await fixture(t);
  await packageWithAiTasks(f, ID, [{kind: TASK_KIND, stages: {prepare: 'specimen_prepare:v1', commit: 'specimen_commit:v1'}}]);
  pluginDirectory(t, f);

  const h = await launch(f);
  const pkg = h.declarations.find(d => d.pluginId === ID)!;
  await h.pluginData.run({
    packageKey: pkg.packageKey,
    capability: CAPABILITY,
    operation: 'seed_item',
    requestId: 'seed-sp-cmd-1',
    payload: {id: 'sp-cmd-1', label: 'Beta specimen'},
  });

  const app = testApp(f.root);
  const credentials = JsonCredentialStore.fromPath(join(f.root, 'configuration/ai-credentials.json'));
  const manager = new AiRunManager();

  const baseDraft = {
    taskKind: TASK_KIND,
    providerId: 'fixture-generation',
    userGoal: 'sp-cmd-1',
    pipelineVersion: 'v1',
    promptVersion: 'v1',
    outputSchemaVersion: 1,
    maxInputTokens: 1000,
    maxOutputTokens: 128,
    timeoutMs: 5000,
    scopeItems: [{
      itemKind: 'specimen:item',
      objectId: 'sp-cmd-1',
      parentObjectId: 'batch-1',
      contentSha256: 'a'.repeat(64),
      objectRevision: 3,
    }],
  };

  // Preview succeeds without GenerationPolicySource or domain tables.
  const preview = await previewAiTask(h.store, credentials, decodePluginDraft(baseDraft));
  assert.equal(preview.taskKind, TASK_KIND);
  assert.equal(preview.providerId, 'fixture-generation');
  assert.equal(preview.isCloud, false);
  assert.equal(preview.inputItemCount, 1n);
  assert.equal(preview.scopeItems.length, 1);
  assert.equal(preview.scopeItems[0]!.itemKind, 'specimen:item');
  assert.equal(preview.scopeItems[0]!.objectId, 'sp-cmd-1');
  assert.equal(preview.scopeItems[0]!.objectRevision, 3n);
  assert.equal(preview.scopeHash.length, 64);

  // Rejects mismatched confirmedScopeHash and legacy domain-specific fields.
  await assert.rejects(
    startAiRun(app, h.store, credentials, manager, decodePluginDraft({...baseDraft, confirmedScopeHash: '0'.repeat(64)})),
    (cause: unknown) => cause instanceof AiCommandError && cause.code() === 'invalid_input',
  );
  await assert.rejects(
    previewAiTask(h.store, credentials, decodePluginDraft({...baseDraft, baseCandidateId: 'legacy-candidate'})),
    (cause: unknown) => cause instanceof AiCommandError && cause.code() === 'invalid_input',
  );

  // Start executes asynchronously through AiRunManager and completes cleanly.
  const started = await startAiRun(app, h.store, credentials, manager, decodePluginDraft({
    ...baseDraft,
    confirmedScopeHash: preview.scopeHash,
  }));
  assert.equal(started.taskKind, TASK_KIND);
  assert.equal(started.scopeItems.length, 1);
  assert.equal(started.scopeItems[0]!.itemKind, 'specimen:item');

  let finalRun = started;
  const deadline = Date.now() + 10_000;
  while (finalRun.finishedAt === null && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 25));
    finalRun = await getAiRun(h.store, manager, started.id);
  }
  assert.equal(finalRun.status, 'needs_review');
  assert.deepEqual(
    finalRun.stages.map(stage => `${stage.stageKind}:${stage.status}`).sort(),
    ['generating:succeeded', 'specimen_commit:v1:succeeded', 'specimen_prepare:v1:succeeded'],
  );

  const listed = await h.store.query(db => listRuns(db, 10n));
  assert.ok(listed.some(item => item.id === started.id && item.status === 'needs_review'));

  await h.store.query(async db => {
    const scopeRow = await db.get('select item_kind, object_id, object_revision from core_ai_scope_items_v1 where run_id = ?1', [started.id]) as {item_kind: string; object_id: string; object_revision: number | bigint};
    assert.equal(scopeRow.item_kind, 'specimen:item');
    assert.equal(scopeRow.object_id, 'sp-cmd-1');
    assert.equal(Number(scopeRow.object_revision), 3);
  });

  const committed = await h.pluginData.run({
    packageKey: pkg.packageKey,
    capability: CAPABILITY,
    operation: 'read_results',
    payload: {},
  }) as {rows: readonly {runId: string; modelId: string; rawContent: string}[]};
  assert.equal(committed.rows.length, 1);
  assert.equal(committed.rows[0]!.runId, started.id);
  assert.equal(committed.rows[0]!.modelId, 'fixture-v1');
});

test('plugin AI task commits evidence bundle and custom-kind candidate via core.ai-artifacts participant, revises, and survives cold reopen', async t => {
  const f = await fixture(t);
  const ARTIFACT_ID = 'sample-ai-artifacts';
  const ARTIFACT_CAP = 'sample.artifacts';
  const ARTIFACT_TASK = 'specimen:summarize';
  const ARTIFACT_BACKEND = `#!/usr/bin/env node
import {serveBackend, BackendFailure} from ${JSON.stringify(sdk)};
const text = value => ({kind: 'text', value});
await serveBackend({
  async prepare_artifact({payload}) {
    return {
      messages: [
        {role: 'system', content: 'Produce a concise structured JSON artifact.'},
        {role: 'user', content: 'Target: ' + payload.run.userGoal},
      ],
    };
  },
  async commit_artifact({payload, write, callParticipant}) {
    const bundle = await callParticipant('core.ai-artifacts', 'saveEvidenceBundle', {
      runId: payload.run.id,
      scopeHash: payload.run.scopeHash,
      retrievalConfigVersion: 'specimen-v1',
      validationStatus: 'valid',
    });
    // Idempotent replay inside the same transaction returns the same bundle.
    const replayBundle = await callParticipant('core.ai-artifacts', 'saveEvidenceBundle', {
      id: bundle.id,
      runId: payload.run.id,
      scopeHash: payload.run.scopeHash,
      retrievalConfigVersion: 'specimen-v1',
      validationStatus: 'valid',
    });
    if (replayBundle.id !== bundle.id) throw new BackendFailure('internal_mismatch', 'bundle replay mismatch');
    const candidate = await callParticipant('core.ai-artifacts', 'saveCandidate', {
      runId: payload.run.id,
      evidenceBundleId: bundle.id,
      candidateKind: 'specimen:summary_v1',
      schemaVersion: 1,
      payload: {summary: payload.response.content, model: payload.response.modelId},
      changeReason: 'initial ai output',
    });
    await write('put_link', [text(payload.run.id), text(bundle.id), text(candidate.id)]);
    return {status: 'needs_review'};
  },
  async revise_artifact({payload, callParticipant}) {
    return callParticipant('core.ai-artifacts', 'reviseCandidate', payload);
  },
  async read_artifact({payload, callParticipant}) {
    return callParticipant('core.ai-artifacts', 'readCandidate', payload);
  },
  async set_state({payload, callParticipant}) {
    return callParticipant('core.ai-artifacts', 'setReviewState', payload);
  },
  async illegal_read_write({payload, callParticipant}) {
    return callParticipant('core.ai-artifacts', 'saveEvidenceBundle', payload);
  },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;
  await writePackage(join(f.packages, ARTIFACT_ID), ARTIFACT_ID, [
    'create table sample_ai_artifacts__links (run_id text primary key, bundle_id text not null, candidate_id text not null);',
  ], {
    capability: ARTIFACT_CAP,
    participants: ['core.ai-artifacts'],
    agent: {
      aiTasks: [{
        kind: ARTIFACT_TASK,
        prepare: 'prepare_artifact',
        commit: 'commit_artifact',
      }],
    },
    backend: ARTIFACT_BACKEND,
    statements: {
      put_link: ['write', 'insert into sample_ai_artifacts__links (run_id, bundle_id, candidate_id) values (?1, ?2, ?3)', [['text', false], ['text', false], ['text', false]], []],
    },
    operations: [
      ['prepare_artifact', 'read'],
      ['commit_artifact', 'write'],
      ['revise_artifact', 'write'],
      ['set_state', 'write'],
      ['read_artifact', 'read'],
      ['illegal_read_write', 'read'],
    ],
  });

  pluginDirectory(t, f);
  const h = await launch(f);
  const pkg = h.declarations.find(item => item.pluginId === ARTIFACT_ID);
  assert.ok(pkg);
  const app = testApp(f.root);
  const credentials = JsonCredentialStore.fromPath(join(f.root, 'configuration/ai-credentials.json'));
  const manager = new AiRunManager();
  const draft = decodePluginDraft({
    taskKind: ARTIFACT_TASK,
    providerId: 'fixture-generation',
    userGoal: 'artifact-goal',
    pipelineVersion: 'v1',
    promptVersion: 'v1',
    outputSchemaVersion: 1,
    maxInputTokens: 1000,
    maxOutputTokens: 128,
    timeoutMs: 5000,
    scopeItems: [{itemKind: 'specimen:item', objectId: 'sp-art-1', parentObjectId: null, contentSha256: null, objectRevision: 1}],
  });
  const preview = await previewAiTask(h.store, credentials, draft);
  const started = await startAiRun(app, h.store, credentials, manager, decodePluginDraft({
    taskKind: ARTIFACT_TASK,
    providerId: 'fixture-generation',
    userGoal: 'artifact-goal',
    pipelineVersion: 'v1',
    promptVersion: 'v1',
    outputSchemaVersion: 1,
    maxInputTokens: 1000,
    maxOutputTokens: 128,
    timeoutMs: 5000,
    scopeItems: [{itemKind: 'specimen:item', objectId: 'sp-art-1', parentObjectId: null, contentSha256: null, objectRevision: 1}],
    confirmedScopeHash: preview.scopeHash,
  }));
  let finalRun = started;
  const deadline = Date.now() + 10_000;
  while (finalRun.finishedAt === null && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 25));
    finalRun = await getAiRun(h.store, manager, started.id);
  }
  assert.equal(finalRun.status, 'needs_review');

  // Read back the candidate & bundle via core.ai-artifacts readCandidate.
  const read1 = await h.pluginData.run({
    packageKey: pkg.packageKey,
    capability: ARTIFACT_CAP,
    operation: 'read_artifact',
    payload: {runId: started.id},
  }) as {candidate: {id: string; runId: string; evidenceBundleId: string; candidateKind: string; currentRevision: number; reviewState: string; revision: {revision: number; editorKind: string; sourceRunId: string | null; payloadJson: string}}};
  assert.ok(read1.candidate);
  assert.equal(read1.candidate.candidateKind, 'specimen:summary_v1');
  assert.equal(read1.candidate.currentRevision, 1);
  assert.equal(read1.candidate.reviewState, 'unreviewed');
  assert.equal(read1.candidate.revision.editorKind, 'ai');
  assert.equal(read1.candidate.revision.sourceRunId, started.id);
  assert.ok(read1.candidate.revision.payloadJson.includes('fixture-v1'));

  // Revise candidate with CAS check, and reject stale expectedRevision.
  const revised = await h.pluginData.run({
    packageKey: pkg.packageKey,
    capability: ARTIFACT_CAP,
    operation: 'revise_artifact',
    payload: {
      candidateId: read1.candidate.id,
      expectedRevision: 1,
      payload: {summary: 'edited human summary', model: 'fixture-v1'},
      changeReason: 'human correction',
    },
    requestId: 'revise-req-1',
  }) as {currentRevision: number; reviewState: string};
  assert.equal(revised.currentRevision, 2);
  assert.equal(revised.reviewState, 'edited');

  await assert.rejects(
    h.pluginData.run({
      packageKey: pkg.packageKey,
      capability: ARTIFACT_CAP,
      operation: 'revise_artifact',
      payload: {candidateId: read1.candidate.id, expectedRevision: 1, payload: {summary: 'stale'}},
      requestId: 'revise-req-2',
    }),
    (cause: unknown) => cause instanceof PluginDeclaredError && cause.code === 'revision_conflict',
  );

  const updatedState = await h.pluginData.run({
    packageKey: pkg.packageKey,
    capability: ARTIFACT_CAP,
    operation: 'set_state',
    payload: {candidateId: read1.candidate.id, reviewState: 'accepted_after_edit'},
    requestId: 'state-req-1',
  }) as {candidateId: string; reviewState: string};
  assert.equal(updatedState.candidateId, read1.candidate.id);
  assert.equal(updatedState.reviewState, 'accepted_after_edit');

  await assert.rejects(
    h.pluginData.run({
      packageKey: pkg.packageKey,
      capability: ARTIFACT_CAP,
      operation: 'set_state',
      payload: {candidateId: read1.candidate.id, reviewState: 'invalid_state'},
      requestId: 'state-req-2',
    }),
    (cause: unknown) => cause instanceof PluginDeclaredError && cause.code === 'invalid_input',
  );

  // Read-only operation cannot invoke write participant action.
  await assert.rejects(
    h.pluginData.run({
      packageKey: pkg.packageKey,
      capability: ARTIFACT_CAP,
      operation: 'illegal_read_write',
      payload: {runId: started.id, scopeHash: preview.scopeHash, retrievalConfigVersion: 'v1', validationStatus: 'valid'},
    }),
    (cause: unknown) => cause instanceof PluginDeclaredError && cause.code === 'plugin_participant_read_only',
  );

  // Cold reopen preserves candidate, both immutable revisions, and plugin link table.
  await h.pluginData.shutdown();
  await h.store.sharedAgentConnection().close();
  const reopened = await launch(f);
  const reopenedPkg = reopened.declarations.find(item => item.pluginId === ARTIFACT_ID);
  assert.ok(reopenedPkg);
  const readAfterReopen = await reopened.pluginData.run({
    packageKey: reopenedPkg.packageKey,
    capability: ARTIFACT_CAP,
    operation: 'read_artifact',
    payload: {candidateId: read1.candidate.id},
  }) as {candidate: {currentRevision: number; reviewState: string; revision: {revision: number; editorKind: string; sourceRunId: string | null; payloadJson: string}}};
  assert.equal(readAfterReopen.candidate.currentRevision, 2);
  assert.equal(readAfterReopen.candidate.reviewState, 'accepted_after_edit');
  assert.equal(readAfterReopen.candidate.revision.editorKind, 'human');
  assert.equal(readAfterReopen.candidate.revision.sourceRunId, null);
  assert.ok(readAfterReopen.candidate.revision.payloadJson.includes('edited human summary'));
});
