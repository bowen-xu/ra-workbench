/** Concurrency regression tests for Core's unified lock hierarchy DAG:
 *
 * 1. Cold-start high-concurrency mix of `fileResults`, ordinary SQL reads,
 *    `withReadScope`, and cross-plugin `invokeNestedRead` (targets the 0.8.12
 *    AB-BA deadlock between BackendSlot and DatabaseGuard, plus C3 cold-start
 *    environment loss on nested reads and bounded lock-wait timeout).
 * 2. Cross-layer contention between Content GC (`contentWrite -> connection`)
 *    and transactional content users (`publishWorkspaceRevision`,
 *    `insertSubmission` with images, `StoredSubmissionImages.save`,
 *    `core.content-objects` import + `openBinaryResult`), plus single/two-level
 *    object path compatibility (targets C2 and C5). */
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, readFile, stat, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {SubmissionInputSerde, type SubmissionInput} from '@research-assistant/agent-core/submission';
import type {WorkspaceManifest} from '@research-assistant/agent-core/workspace';
import {sources} from '../../src/app/core-sources.mts';
import {StoredSubmissionImages} from '../../src/ai/structured-support.mts';
import {ContentGcManager} from '../../src/content/gc-manager.mts';
import {completeRevisionAssetBackfill, sweepCandidates} from '../../src/content/gc.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {PluginDataError} from '../../src/plugin-data/errors.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {RwLockReentryError} from '../../src/storage/synchronization.mts';
import * as executionWorkspaces from '../../src/agent/repository/execution-workspaces.mts';
import {WorkspaceSubmissionService} from '../../src/agent/workspace-submission.mts';
import {SessionKindProviders} from '../../src/agent/session-kinds.mts';
import {open as openWorkspaceStore} from '../../src/agent/workspace-submission/workspace.mts';
import {publishWorkspaceChanges} from '../../src/agent/workspace-submission/workspace/publication.mts';
import {fixture, json, sdk, start, writePackage} from './plugin-data-fixture.mts';

const JSON_WIRE_SDK = new URL('./json-wire.js', sdk).href;

const LIBRARY_BACKEND = `#!/usr/bin/env node
import {serveBackend, BackendFailure} from ${JSON.stringify(sdk)};
import {decodeJsonValue, encodeJsonValue} from ${JSON.stringify(JSON_WIRE_SDK)};
await serveBackend({
  async file_list({payload, fileResult}) {
    if (!fileResult) throw new BackendFailure('sample_file_mode_missing', 'file context required');
    await fileResult.open('source', [{kind: 'text', value: payload.scope ?? 'one'}]);
    const chunks = [];
    for (let chunk = await fileResult.read(); chunk !== null; chunk = await fileResult.read()) chunks.push(chunk);
    const input = Buffer.concat(chunks);
    const values = [];
    for (let offset = 0; offset < input.length;) {
      const kind = input.readUInt8(offset);
      const size = Number(input.readBigUInt64BE(offset + 1));
      offset += 9;
      if (kind !== 3) throw new BackendFailure('sample_column_type', 'text column required');
      values.push(decodeJsonValue(input.subarray(offset, offset + size)));
      offset += size;
    }
    const output = encodeJsonValue(values);
    for (let offset = 0; offset < output.length; offset += 65536) {
      await fileResult.write(output.subarray(offset, offset + 65536));
    }
    return null;
  },
  async read_plain({payload, read}) {
    const rows = await read('plain_list', [{kind: 'text', value: payload.scope ?? 'one'}]);
    return {count: rows.length, first: rows[0]?.[0]?.value ?? null};
  },
  async read_scoped({payload, read}) {
    const rows = await read('plain_list', [{kind: 'text', value: payload.scope ?? 'one'}]);
    return {scopedCount: rows.length};
  },
  async nested_env({callParticipant}) {
    return callParticipant('core.plugin-operations', 'invokeRead', {
      capability: 'sample.provider',
      operation: 'report_env_and_read',
      payload: {},
    });
  },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)}, {protocolVersion: 2});
`;

const ENV_PROVIDER_BACKEND = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
await serveBackend({
  async report_env_and_read({read}) {
    const rows = await read('provider_items');
    return {
      workspace: process.env.RESEARCH_ASSISTANT_PLUGIN_DATA ?? null,
      secret: process.env.RESEARCH_ASSISTANT_MCP_SECRET ?? null,
      items: rows.map(([id, label]) => ({id: id.value, label: label.value})),
    };
  },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;

const CONTENT_AGENT_BACKEND = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
await serveBackend({
  async put_content({payload, callParticipant}) {
    return callParticipant('core.content-objects', 'putBytes', payload);
  },
  async open_binary({payload, callParticipant}) {
    return callParticipant('core.content-objects', 'openBinaryResult', payload);
  },
  async insert_submission({payload, callParticipant}) {
    return callParticipant('core.agent-sessions', 'insertSubmission', payload);
  },
  async publish_revision({payload, callParticipant}) {
    return callParticipant('core.agent-sessions', 'publishWorkspaceRevision', payload);
  },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;

// Minimal valid 1x1 PNG (67 bytes).
const SAMPLE_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Deadlock or hang detected (${label}) after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

test('regression 1: cold-start fileResults + ordinary reads + withReadScope + nested read never AB-BA deadlock and preserve cold nested environment', async t => {
  const f = await fixture(t);
  const libraryDir = join(f.packages, 'sample-library');
  await writePackage(libraryDir, 'sample-library', [
    'create table sample_library__items(id text primary key, scope text not null, body text not null);',
  ], {
    backend: LIBRARY_BACKEND,
    backendProtocolVersion: 2,
    participants: ['core.plugin-operations'],
    statements: {
      source: ['read', 'select body from sample_library__items where scope = ?1 order by id', [['text', false]], [['text', false]]],
      plain_list: ['read', 'select body from sample_library__items where scope = ?1 order by id', [['text', false]], [['text', false]]],
    },
    operations: [
      ['file_list', 'read', 'exact-json'],
      ['read_plain', 'read'],
      ['read_scoped', 'read'],
      ['nested_env', 'read'],
    ],
  });
  // Declare the fileResult entry and its required capability in sample-library's manifest.
  const manifestPath = join(libraryDir, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
    consumes: {required: {id: string; version: number; provider: string}[]; optional: unknown[]};
    data: Record<string, unknown>;
  };
  manifest.consumes.required.push({id: 'core.plugin-file-results', version: 1, provider: 'core'});
  manifest.data.fileResults = [{name: 'exact_words', capability: 'sample.storage', operation: 'file_list', statement: 'source'}];
  await writeFile(manifestPath, JSON.stringify(manifest));

  await writePackage(join(f.packages, 'sample-env-provider'), 'sample-env-provider', [
    'create table sample_env_provider__items(id text primary key, label text not null);',
  ], {
    capability: 'sample.provider',
    backend: ENV_PROVIDER_BACKEND,
    statements: {
      provider_items: ['read', 'select id, label from sample_env_provider__items order by id', [], [['text', false], ['text', false]]],
    },
    operations: [['report_env_and_read', 'read']],
  });

  const runtime = await openNoteProjectionRuntime();
  const catalog = new RuntimePluginCatalog(f.packages);
  const service = new PluginDataService(catalog, {
    deadlineMs: 10_000,
    acquireDeadlineMs: 10_000,
    backendEnvironment: (pluginId, {pluginWorkspacesDir}) => ({
      RESEARCH_ASSISTANT_PLUGIN_DATA: join(pluginWorkspacesDir, pluginId),
    }),
  });
  service.setBackendCredentialResolver({
    async resolveMcp(handle) {
      if (handle === 'mcp:plugin-backend/sample-env-provider') return {expose: () => 'provider-secret-1'};
      throw new Error('CredentialMissing');
    },
  });
  const listing = await catalog.discover();
  const pluginData = (await Promise.all(listing.packages.map(item => service.declaration(item.packageKey)))).filter(item => item !== undefined);
  const store = await AppStore.openWithPaths(
    {dataDirectory: f.data, agentConfigurationDirectory: join(f.root, 'configuration')},
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: runtime, pluginData, pluginDataSelectionComplete: true}),
  );
  service.attach(store);
  f.closers.push(async () => {
    await service.shutdown();
    await store.sharedAgentConnection().close();
    await catalog[Symbol.asyncDispose]();
    runtime.close();
  });

  const key = (id: string) => listing.packages.find(item => (item.manifest as {id: string}).id === id)!.packageKey;
  const libraryKey = key('sample-library');
  const providerKey = key('sample-env-provider');

  // Seed rows in both plugins directly before any backend has started.
  await store.query(async db => {
    await db.run("insert into sample_library__items(id, scope, body) values ('a', 'one', '{\"word\":\"alpha\"}'), ('b', 'one', '{\"word\":\"beta\"}')", []);
    await db.run("insert into sample_env_provider__items(id, label) values ('p1', 'from-provider')", []);
  });

  const expectedProviderWorkspace = join(store.pluginWorkspacesDirectory(), 'sample-env-provider');

  // Round 0: both backends are completely cold. Trigger nested_env alongside
  // fileResults, plain SQL reads, and withReadScope simultaneously so
  // sample-env-provider is cold-started through invokeNestedRead while
  // sample-library contends on fileResults vs ordinary reads (the 0.8.12 trigger).
  const coldResults = await withTimeout(Promise.all([
    service.run({packageKey: libraryKey, capability: 'sample.storage', operation: 'file_list', payload: {scope: 'one'}, valueFormat: 'exact-json'}),
    service.run({packageKey: libraryKey, capability: 'sample.storage', operation: 'read_plain', payload: {scope: 'one'}}),
    service.run({packageKey: libraryKey, capability: 'sample.storage', operation: 'file_list', payload: {scope: 'one'}, valueFormat: 'exact-json'}),
    service.run({packageKey: libraryKey, capability: 'sample.storage', operation: 'nested_env', payload: {}}),
    service.withReadScope({packageKey: libraryKey, capability: 'sample.storage', operation: 'read_scoped'}, scope => scope.read({scope: 'one'})),
  ]), 15_000, 'cold-start concurrent mix');

  assert.deepEqual(coldResults[0], [{word: 'alpha'}, {word: 'beta'}]);
  assert.deepEqual(coldResults[1], {count: 2, first: '{"word":"alpha"}'});
  assert.deepEqual(coldResults[2], [{word: 'alpha'}, {word: 'beta'}]);
  assert.deepEqual(coldResults[3], {
    workspace: expectedProviderWorkspace,
    secret: 'provider-secret-1',
    items: [{id: 'p1', label: 'from-provider'}],
  });
  assert.deepEqual(coldResults[4], {scopedCount: 2});

  // Rounds 1..6: sustained multi-round concurrency across all 4 paths plus direct provider calls.
  for (let round = 1; round <= 6; round++) {
    const batch = await withTimeout(Promise.all([
      service.run({packageKey: libraryKey, capability: 'sample.storage', operation: 'file_list', payload: {scope: 'one'}, valueFormat: 'exact-json'}),
      service.run({packageKey: libraryKey, capability: 'sample.storage', operation: 'file_list', payload: {scope: 'one'}, valueFormat: 'exact-json'}),
      service.run({packageKey: libraryKey, capability: 'sample.storage', operation: 'read_plain', payload: {scope: 'one'}}),
      service.run({packageKey: libraryKey, capability: 'sample.storage', operation: 'read_plain', payload: {scope: 'one'}}),
      service.withReadScope({packageKey: libraryKey, capability: 'sample.storage', operation: 'read_scoped'}, scope => scope.read({scope: 'one'})),
      service.run({packageKey: libraryKey, capability: 'sample.storage', operation: 'nested_env', payload: {}}),
      service.run({packageKey: providerKey, capability: 'sample.provider', operation: 'report_env_and_read', payload: {}}),
    ]), 15_000, `round-${round}`);

    assert.deepEqual(batch[0], [{word: 'alpha'}, {word: 'beta'}]);
    assert.deepEqual(batch[1], [{word: 'alpha'}, {word: 'beta'}]);
    assert.deepEqual(batch[2], {count: 2, first: '{"word":"alpha"}'});
    assert.deepEqual(batch[3], {count: 2, first: '{"word":"alpha"}'});
    assert.deepEqual(batch[4], {scopedCount: 2});
    assert.deepEqual(batch[5], {workspace: expectedProviderWorkspace, secret: 'provider-secret-1', items: [{id: 'p1', label: 'from-provider'}]});
    assert.deepEqual(batch[6], {workspace: expectedProviderWorkspace, secret: 'provider-secret-1', items: [{id: 'p1', label: 'from-provider'}]});
  }

  // Bounded wait without caller AbortSignal: when the SQL connection is held
  // past acquireDeadlineMs, the operation fails cleanly with plugin_data_lock_timeout.
  const shortService = new PluginDataService(catalog, {deadlineMs: 200, acquireDeadlineMs: 120});
  shortService.attach(store);
  f.closers.push(() => shortService.shutdown());
  const blocker = await store.connection();
  try {
    await assert.rejects(
      () => shortService.run({packageKey: libraryKey, capability: 'sample.storage', operation: 'read_plain', payload: {scope: 'one'}}),
      (cause: unknown) => cause instanceof PluginDataError && cause.code === 'plugin_data_lock_timeout' && cause.outcome === 'notStarted',
    );
  } finally {
    await blocker.close();
  }
});

test('regression 2: Content GC interleaved with publishWorkspaceRevision, insertSubmission, content import, openBinaryResult and legacy/canonical paths', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, 'sample-content-agent'), 'sample-content-agent', [], {
    agent: {
      submissionKinds: [
        {kind: 'note', instructions: 'Synthetic note assistant.\n\n', check: 'open_binary', prepare: 'insert_submission', lookup: 'open_binary'},
        {kind: 'workspace', instructions: 'Synthetic workspace assistant.\n\n', check: 'open_binary', prepare: 'insert_submission', lookup: 'open_binary'},
      ],
    },
    participants: ['core.content-objects', 'core.agent-sessions'],
    backend: CONTENT_AGENT_BACKEND,
    statements: {},
    operations: [
      ['put_content', 'write'],
      ['open_binary', 'read'],
      ['insert_submission', 'write'],
      ['publish_revision', 'write'],
    ],
  });

  const app = await start(t, f, 15_000);
  const pkgKey = app.packages.find(item => (item.manifest as {id: string}).id === 'sample-content-agent')!.packageKey;
  const conversationId = '10000000-0000-4000-8000-000000000e01';
  const workspaceResourceId = '10000000-0000-4000-8000-000000000e06';
  const baseRequestId = '10000000-0000-4000-8000-000000000e02';
  const baseTurnId = '10000000-0000-4000-8000-000000000e03';
  const baseContextSnapshotId = '10000000-0000-4000-8000-000000000e04';
  const leaseId = '10000000-0000-4000-8000-000000000e05';

  // Seed conversation + bindings + one baseline submission for workspace revision publishing.
  await app.core(`
    insert into agent_conversations (id, title) values ('${conversationId}', 'Concurrency test');
    insert into agent_conversation_bindings (conversation_id, resource_kind, resource_id)
      values ('${conversationId}', 'note', 'note-1'), ('${conversationId}', 'workspace', '${workspaceResourceId}');
  `);

  // Save a submission image using the L1-first ContentAccessToken contract.
  let savedImageSha = '';
  {
    await using contentLease = await app.store.contentRead();
    const guard = await app.store.connection();
    try {
      const images = new StoredSubmissionImages(guard.raw, app.store, contentLease.value);
      savedImageSha = await images.save(`data:image/png;base64,${SAMPLE_PNG_BASE64}`);
    } finally {
      await guard.close();
    }
  }
  assert.match(savedImageSha, /^[0-9a-f]{64}$/u);

  // Seed a real WorkspaceLease and execution_workspaces binding for publishWorkspaceRevision.
  const baselineBytes = Buffer.from('baseline content v0\n', 'utf8');
  const baselineSha = createHash('sha256').update(baselineBytes).digest('hex');
  await mkdir(app.store.agentWorkspaceDirectory(), {recursive: true});
  const copies = await openWorkspaceStore(app.store);
  try {
    const manifest: WorkspaceManifest = {
      schema_version: 1,
      identity: {
        conversation_id: conversationId,
        turn_id: baseTurnId,
        environment_id: `workspace:${workspaceResourceId}`,
        lease_id: leaseId,
      },
      files: [{
        file: {
          path: 'draft.txt',
          version: {sha256: baselineSha, byte_size: BigInt(baselineBytes.byteLength), executable: false},
        },
        source: {resource_id: workspaceResourceId, revision: 'r0', editor: null},
      }],
    };
    const lease = await copies.create(manifest, [{path: 'draft.txt', bytes: baselineBytes}]);
    try {
      const [manifestHash, manifestJson] = executionWorkspaces.encoded(lease.manifest());
      await app.store.query(async db => {
        await db.run(
          "insert into agent_submissions (conversation_id, request_id, turn_id, context_snapshot_id, schema_version, input_json, created_at) values (?1, ?2, ?3, ?4, 1, '{}', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
          [conversationId, baseRequestId, baseTurnId, baseContextSnapshotId],
        );
        await db.run(
          'insert into agent_execution_workspaces (conversation_id, request_id, turn_id, context_snapshot_id, resource_id, lease_id, manifest_hash, manifest_json) values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)',
          [conversationId, baseRequestId, baseTurnId, baseContextSnapshotId, workspaceResourceId, leaseId, manifestHash, manifestJson],
        );
      });
    } finally {
      await lease[Symbol.asyncDispose]();
    }
  } finally {
    await copies[Symbol.asyncDispose]();
  }

  // Seed two legacy single-level (`aa/<sha256>`) content objects:
  // 1) legacyOrphan: unreferenced GC candidate -> must be swept cleanly (no unsafe_path).
  // 2) legacyReadable: opened via openBinaryResult while GC runs -> must stay intact.
  const legacyOrphanBytes = Buffer.from('legacy-single-level-orphan-payload', 'utf8');
  const legacyOrphanSha = createHash('sha256').update(legacyOrphanBytes).digest('hex');
  const legacyOrphanRel = `${legacyOrphanSha.slice(0, 2)}/${legacyOrphanSha}`;
  const legacyOrphanFull = join(app.store.contentDirectory(), legacyOrphanRel);
  await mkdir(join(app.store.contentDirectory(), legacyOrphanSha.slice(0, 2)), {recursive: true});
  await writeFile(legacyOrphanFull, legacyOrphanBytes);

  const legacyReadableBytes = Buffer.from('legacy-single-level-readable-payload', 'utf8');
  const legacyReadableSha = createHash('sha256').update(legacyReadableBytes).digest('hex');
  const legacyReadableRel = `${legacyReadableSha.slice(0, 2)}/${legacyReadableSha}`;
  const legacyReadableFull = join(app.store.contentDirectory(), legacyReadableRel);
  await mkdir(join(app.store.contentDirectory(), legacyReadableSha.slice(0, 2)), {recursive: true});
  await writeFile(legacyReadableFull, legacyReadableBytes);

  await app.store.query(async db => {
    await db.run(
      "insert into content_objects (sha256, relative_path, mime_type, byte_size, created_at) values (?1, ?2, 'application/octet-stream', ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
      [legacyOrphanSha, legacyOrphanRel, legacyOrphanBytes.byteLength],
    );
    await db.run(
      "insert or replace into content_object_gc_candidates (content_sha256, unreferenced_since, not_before, reason) values (?1, '2000-01-01T00:00:00Z', '2000-01-01T00:00:00Z', 'live_reference_removed')",
      [legacyOrphanSha],
    );
    await db.run(
      "insert into content_objects (sha256, relative_path, mime_type, byte_size, created_at) values (?1, ?2, 'application/octet-stream', ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
      [legacyReadableSha, legacyReadableRel, legacyReadableBytes.byteLength],
    );
  });

  // First import one canonical object so we also have a two-level object for openBinaryResult.
  const canonicalSeedBytes = Buffer.from('canonical-two-level-seed-payload', 'utf8');
  const seedPut = json(await app.run('put_content', {
    bytesBase64: canonicalSeedBytes.toString('base64'),
    mimeType: 'application/octet-stream',
  }, randomUUID(), 'sample-content-agent'));
  const canonicalSeedSha = String(seedPut.sha256);
  const seedRow = await app.store.query(db => db.get<{relative_path: string}>('select relative_path from content_objects where sha256 = ?1', [canonicalSeedSha]));
  assert.equal(
    seedRow?.relative_path,
    `${canonicalSeedSha.slice(0, 2)}/${canonicalSeedSha.slice(2, 4)}/${canonicalSeedSha}`,
    'New core.content-objects writes must use canonical two-level aa/bb/<sha256> paths',
  );

  // Build host submission payload for insertSubmission (with PNG image).
  const hostInput = decodeJsonValue(SubmissionInputSerde.encode({
    remoteCompactionV2: null,
    userInput: [],
    skillInstructions: [],
    text: 'Check image under GC contention',
    model: {providerId: 'sample', modelId: 'synthetic', revision: null},
    reasoningEffort: null,
    serviceTier: null,
    context: [],
    instructions: [],
    instructionConfigs: [],
    skills: [],
  } as SubmissionInput));

  // Complete initial revision asset backfill so sweepCandidates is unblocked.
  await completeRevisionAssetBackfill(app.store, new ContentGcManager());

  // Interleave GC (contentWrite -> connection) with all L3 content-touching paths across 4 rounds.
  const gcWarnings: string[] = [];
  for (let round = 0; round < 4; round++) {
    const freshBytes = Buffer.from(`round-${round}-fresh-object-${randomUUID()}`, 'utf8');
    const submissionReqId = randomUUID();
    const updatedDraftBytes = Buffer.from(`revised content round ${round}\n`, 'utf8');

    const [
      gcA,
      gcB,
      putRes,
      binCanonical,
      binLegacy,
      subRes,
      revRes,
      directImageSave,
    ] = await withTimeout(Promise.all([
      sweepCandidates(app.store, new ContentGcManager(), true),
      sweepCandidates(app.store, new ContentGcManager(), true),
      app.run('put_content', {
        bytesBase64: freshBytes.toString('base64'),
        mimeType: 'text/plain',
      }, randomUUID(), 'sample-content-agent'),
      app.service.runTransport({
        packageKey: pkgKey,
        capability: 'sample.storage',
        operation: 'open_binary',
        payload: {sha256: canonicalSeedSha},
      }),
      app.service.runTransport({
        packageKey: pkgKey,
        capability: 'sample.storage',
        operation: 'open_binary',
        payload: {sha256: legacyReadableSha},
      }),
      app.run('insert_submission', {
        conversationId,
        requestId: submissionReqId,
        host: hostInput,
        context: [{sourceId: 'note:1', kind: 'note', resourceId: 'note-1', revision: 'r1', anchor: null, text: 'hello'}],
        images: [{sourceId: `img:${round}`, contentSha256: savedImageSha}],
        identity: {scope: 'sample', resourceId: 'note-1', revision: 'r1'},
        phase: 'sample-prepare',
      }, submissionReqId, 'sample-content-agent'),
      app.run('publish_revision', {
        conversationId,
        requestId: baseRequestId,
        resourceId: workspaceResourceId,
        contextSnapshotId: baseContextSnapshotId,
        files: [{path: 'draft.txt', bytesBase64: updatedDraftBytes.toString('base64'), executable: false}],
      }, randomUUID(), 'sample-content-agent'),
      (async () => {
        await using contentLease = await app.store.contentRead();
        const guard = await app.store.connection();
        try {
          return await new StoredSubmissionImages(guard.raw, app.store, contentLease.value)
            .save(`data:image/png;base64,${SAMPLE_PNG_BASE64}`);
        } finally {
          await guard.close();
        }
      })(),
    ]), 20_000, `content-gc-round-${round}`);

    gcWarnings.push(...gcA[2], ...gcB[2]);
    const putObj = json(putRes);
    const putSha = String(putObj.sha256);
    const putRow = await app.store.query(db => db.get<{relative_path: string}>('select relative_path from content_objects where sha256 = ?1', [putSha]));
    assert.equal(putRow?.relative_path, `${putSha.slice(0, 2)}/${putSha.slice(2, 4)}/${putSha}`);

    assert.equal(binCanonical.kind, 'bytes');
    assert.deepEqual(Buffer.from(binCanonical.bytes), canonicalSeedBytes);
    assert.equal(binLegacy.kind, 'bytes');
    assert.deepEqual(Buffer.from(binLegacy.bytes), legacyReadableBytes);

    const subObj = json(subRes);
    assert.ok(typeof subObj.turnId === 'string' && subObj.turnId.length > 0);
    const revObj = json(revRes);
    assert.equal(revObj.changeCount, 1);
    assert.ok(typeof revObj.proposalId === 'string' && revObj.proposalId.length > 0);
    assert.equal(directImageSave, savedImageSha);
  }

  // Verify legacy single-level orphan was collected (not rejected with unsafe_path),
  // while session-retained legacy readable object survived forced GC.
  const orphanStillOnDisk = await stat(legacyOrphanFull).then(() => true, () => false);
  assert.equal(orphanStillOnDisk, false, 'Legacy single-level orphan object must be reclaimed by GC');
  const orphanRow = await app.store.query(db => db.get('select sha256 from content_objects where sha256 = ?1', [legacyOrphanSha]));
  assert.equal(orphanRow, undefined);
  const orphanCandidate = await app.store.query(db => db.get('select content_sha256 from content_object_gc_candidates where content_sha256 = ?1', [legacyOrphanSha]));
  assert.equal(orphanCandidate, undefined);

  // Also verify a newly written canonical two-level object sweeps cleanly without unsafe_path.
  const disposableBytes = Buffer.from(`canonical-disposable-${randomUUID()}`, 'utf8');
  const disposablePut = json(await app.run('put_content', {
    bytesBase64: disposableBytes.toString('base64'),
    mimeType: 'application/octet-stream',
  }, randomUUID(), 'sample-content-agent'));
  const disposableSha = String(disposablePut.sha256);
  const disposablePath = join(app.store.contentDirectory(), disposableSha.slice(0, 2), disposableSha.slice(2, 4), disposableSha);
  assert.equal(await stat(disposablePath).then(() => true, () => false), true);
  await app.store.query(db => db.run(
    "insert or replace into content_object_gc_candidates (content_sha256, unreferenced_since, not_before, reason) values (?1, '2000-01-01T00:00:00Z', '2000-01-01T00:00:00Z', 'live_reference_removed')",
    [disposableSha],
  ));
  await sweepCandidates(app.store, new ContentGcManager(), true);
  assert.equal(await stat(disposablePath).then(() => true, () => false), false, 'Canonical two-level orphan object must be reclaimed by GC');
  assert.equal(await app.store.query(db => db.get('select sha256 from content_objects where sha256 = ?1', [disposableSha])), undefined);
  assert.ok(Array.isArray(gcWarnings));

  assert.equal(app.store.isContentSessionRetained(legacyReadableSha), true, 'openBinaryResult must retain content for the session');
  assert.equal(app.store.isContentSessionRetained(canonicalSeedSha), true, 'openBinaryResult must retain canonical content for the session');
  const readableStillOnDisk = await stat(legacyReadableFull).then(() => true, () => false);
  assert.equal(readableStillOnDisk, true);
});

test('regression 3: withContentWrite fails fast on same-context L1 re-entry and publishWorkspaceChanges never self-deadlocks with contentAccess session-kind providers', async t => {
  const f = await fixture(t);
  const scopeCheckBackend = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
await serveBackend({
  async check_scope() { return {ok: true}; },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;
  await writePackage(join(f.packages, 'sample-content-scope'), 'sample-content-scope', [], {
    agent: {
      submissionKinds: [
        {kind: 'workspace', instructions: 'Synthetic workspace assistant.\n\n', check: 'check_scope'},
      ],
    },
    participants: ['core.content-objects', 'core.agent-sessions'],
    backend: scopeCheckBackend,
    statements: {},
    operations: [
      ['check_scope', 'read'],
    ],
  });

  const app = await start(t, f, 15_000);
  const pkg = app.packages.find(item => (item.manifest as {id: string}).id === 'sample-content-scope')!;
  const {providers: sessionKinds} = SessionKindProviders.new(
    [{
      pluginId: 'sample-content-scope',
      packageKey: pkg.packageKey,
      submissionKinds: [{
        kind: 'workspace',
        instructions: 'Synthetic workspace assistant.\n\n',
        check: {operation: 'check_scope', capability: 'sample.storage'},
      }],
    }],
    call => app.service.run(call),
  );
  assert.ok(sessionKinds !== null);
  const scopedStore = app.store.withSessionKinds(sessionKinds);

  // 1) Lexical AsyncLocalStorage re-entry guard: re-acquiring contentRead or
  // contentWrite inside the same async context throws RwLockReentryError
  // immediately instead of deadlocking, while an independent concurrent reader
  // queues cleanly and proceeds once withContentWrite finishes.
  let independentReadFinished = false;
  const writeTask = app.store.withContentWrite(async () => {
    await assert.rejects(
      () => withTimeout(app.store.contentRead(), 1_000, 'reentry-read'),
      (cause: unknown) => cause instanceof RwLockReentryError && cause.code === 'rw_lock_reentry' && cause.requestedMode === 'read',
    );
    await assert.rejects(
      () => withTimeout(app.store.contentWrite(), 1_000, 'reentry-write'),
      (cause: unknown) => cause instanceof RwLockReentryError && cause.code === 'rw_lock_reentry' && cause.requestedMode === 'write',
    );
    assert.equal(independentReadFinished, false);
    return 'write-ok';
  });
  // Spawn independent reader outside the withContentWrite AsyncLocalStorage scope.
  const independentReader = app.store.contentRead().then(lease => {
    independentReadFinished = true;
    lease.release();
    return 'read-ok';
  });
  const [writeOutcome, readOutcome] = await withTimeout(Promise.all([writeTask, independentReader]), 5_000, 'reentry-and-independent-reader');
  assert.equal(writeOutcome, 'write-ok');
  assert.equal(readOutcome, 'read-ok');

  // 2) publishWorkspaceChanges with a session-kind provider that requires
  // contentAccess (core.content-objects) must confirm scope before acquiring L1
  // contentWrite and never re-enter contentRead inside publishStagedChanges.
  const conversationId = '10000000-0000-4000-8000-000000000f01';
  const workspaceResourceId = '10000000-0000-4000-8000-000000000f06';
  const requestId = '10000000-0000-4000-8000-000000000f02';
  const turnId = '10000000-0000-4000-8000-000000000f03';
  const contextSnapshotId = '10000000-0000-4000-8000-000000000f04';
  const leaseId = '10000000-0000-4000-8000-000000000f05';

  await app.core(`
    insert into agent_conversations (id, title) values ('${conversationId}', 'Publish deadlock regression');
    insert into agent_conversation_bindings (conversation_id, resource_kind, resource_id)
      values ('${conversationId}', 'workspace', '${workspaceResourceId}');
  `);

  const baselineBytes = Buffer.from('\\title{Roadmap to AGI}\n', 'utf8');
  const updatedBytes = Buffer.from('\\title{A Roadmap Toward AGI}\n', 'utf8');
  const baselineSha = createHash('sha256').update(baselineBytes).digest('hex');
  await mkdir(app.store.agentWorkspaceDirectory(), {recursive: true});
  const copies = await openWorkspaceStore(app.store);
  let binding!: executionWorkspaces.Binding;
  let expectedChanges!: Awaited<ReturnType<Awaited<ReturnType<typeof copies.create>>['changes']>>;
  try {
    const manifest: WorkspaceManifest = {
      schema_version: 1,
      identity: {
        conversation_id: conversationId,
        turn_id: turnId,
        environment_id: `workspace:${workspaceResourceId}`,
        lease_id: leaseId,
      },
      files: [{
        file: {
          path: 'main.tex',
          version: {sha256: baselineSha, byte_size: BigInt(baselineBytes.byteLength), executable: false},
        },
        source: {resource_id: workspaceResourceId, revision: 'r0', editor: null},
      }],
    };
    const lease = await copies.create(manifest, [{path: 'main.tex', bytes: baselineBytes}]);
    try {
      await lease.applyTextOperations([{
        path: 'main.tex',
        before: baselineBytes.toString('utf8'),
        after: updatedBytes.toString('utf8'),
      }]);
      expectedChanges = await lease.changes();
      assert.equal(expectedChanges.length, 1);
      const [manifestHash, manifestJson] = executionWorkspaces.encoded(lease.manifest());
      binding = {
        conversation_id: conversationId,
        request_id: requestId,
        resource_id: workspaceResourceId,
        context_snapshot_id: contextSnapshotId,
        turn_id: turnId,
        lease_id: leaseId,
        manifest_hash: manifestHash,
      };
      await app.store.query(async db => {
        await db.run(
          "insert into agent_submissions (conversation_id, request_id, turn_id, context_snapshot_id, schema_version, input_json, created_at) values (?1, ?2, ?3, ?4, 1, '{}', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
          [conversationId, requestId, turnId, contextSnapshotId],
        );
        await db.run(
          'insert into agent_execution_workspaces (conversation_id, request_id, turn_id, context_snapshot_id, resource_id, lease_id, manifest_hash, manifest_json) values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)',
          [conversationId, requestId, turnId, contextSnapshotId, workspaceResourceId, leaseId, manifestHash, manifestJson],
        );
      });
    } finally {
      await lease[Symbol.asyncDispose]();
    }
  } finally {
    await copies[Symbol.asyncDispose]();
  }

  await completeRevisionAssetBackfill(scopedStore, new ContentGcManager());
  const submissionService = WorkspaceSubmissionService.fromAppStore(scopedStore);
  const [proposalId] = await withTimeout(
    Promise.all([
      publishWorkspaceChanges(submissionService, binding, expectedChanges),
      sweepCandidates(scopedStore, new ContentGcManager(), false),
    ]),
    10_000,
    'publishWorkspaceChanges-with-contentAccess-session-kind',
  );
  assert.match(proposalId, /^[0-9a-f-]{36}$/u);
});
