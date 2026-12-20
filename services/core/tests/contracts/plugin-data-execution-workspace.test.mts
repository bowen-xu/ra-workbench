import {createHash, randomUUID} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {PluginDataOperation, PluginDataStatement} from '@research-assistant/workbench-backend-sdk/plugin-data';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {sources} from '../../src/app/core-sources.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {decodeSubmissionKinds} from '../../src/plugin-data/submission-kinds.mts';
import {fixture, sdk, sha, writePackage, type Statement} from './plugin-data-fixture.mts';

const text = {dataType: 'text' as const, nullable: false};
const nullableText = {dataType: 'text' as const, nullable: true};
const integer = {dataType: 'integer' as const, nullable: false};
const nullableInteger = {dataType: 'integer' as const, nullable: true};

const OPERATIONS: readonly PluginDataOperation[] = [
  {name: 'confirm_scope', capability: 'sample.workspace', access: 'read'},
];

const VALID_STATEMENTS: readonly PluginDataStatement[] = [
  {id: 'list_files', sha256: 'a'.repeat(64), access: 'read', parameters: [text], columns: [text, text, text, integer, text, text]},
  {id: 'upsert_file', sha256: 'b'.repeat(64), access: 'write', parameters: [text, text, text, integer, text], columns: []},
  {id: 'delete_file', sha256: 'c'.repeat(64), access: 'write', parameters: [text, text], columns: []},
  {id: 'read_checkpoint', sha256: 'd'.repeat(64), access: 'read', parameters: [text, text], columns: [integer, text]},
  {id: 'touch_item', sha256: 'e'.repeat(64), access: 'write', parameters: [text], columns: []},
  // Invalid variants for negative decode checks.
  {id: 'list_files_write', sha256: '1'.repeat(64), access: 'write', parameters: [text], columns: []},
  {id: 'list_files_nullable_col', sha256: '2'.repeat(64), access: 'read', parameters: [text], columns: [text, text, text, nullableInteger, text, text]},
  {id: 'upsert_file_wrong_param', sha256: '3'.repeat(64), access: 'write', parameters: [text, text, text, text, text], columns: []},
  {id: 'delete_file_nullable_param', sha256: '4'.repeat(64), access: 'write', parameters: [text, nullableText], columns: []},
  {id: 'read_checkpoint_bad_cols', sha256: '5'.repeat(64), access: 'read', parameters: [text, text], columns: [text, text]},
  {id: 'touch_item_read', sha256: '6'.repeat(64), access: 'read', parameters: [text], columns: [text]},
];

const VALID_SPEC = {
  listFilesStatement: 'list_files',
  upsertFileStatement: 'upsert_file',
  deleteFileStatement: 'delete_file',
  readCheckpointStatement: 'read_checkpoint',
};

const PASSIVE_BACKEND = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
await serveBackend({
  async confirm_scope() { return {confirmed: true}; },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;

function workspacePackageMigrations(prefix: string): readonly string[] {
  return [
    `create table ${prefix}items (id text primary key, updated_at text not null);`,
    `create table ${prefix}files (item_id text not null references ${prefix}items(id) on delete cascade, relative_path text not null, file_kind text not null, byte_size integer not null, sha256 text not null, modified_at text not null, primary key(item_id, relative_path));`,
    `create table ${prefix}checkpoints (item_id text not null references ${prefix}items(id) on delete cascade, relative_path text not null, revision integer not null, checkpoint_json text not null, primary key(item_id, relative_path));`,
  ];
}

function workspacePackageStatements(prefix: string): Readonly<Record<string, Statement>> {
  return {
    list_files: [
      'read',
      `select item_id, relative_path, file_kind, byte_size, sha256, modified_at from ${prefix}files where item_id = ?1 order by relative_path`,
      [['text', false]],
      [['text', false], ['text', false], ['text', false], ['integer', false], ['text', false], ['text', false]],
    ],
    upsert_file: [
      'write',
      `insert into ${prefix}files (item_id, relative_path, file_kind, byte_size, sha256, modified_at)
       values (?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       on conflict(item_id, relative_path) do update set
         file_kind = excluded.file_kind,
         byte_size = excluded.byte_size,
         sha256 = excluded.sha256,
         modified_at = excluded.modified_at`,
      [['text', false], ['text', false], ['text', false], ['integer', false], ['text', false]],
      [],
    ],
    delete_file: [
      'write',
      `delete from ${prefix}files where item_id = ?1 and relative_path = ?2`,
      [['text', false], ['text', false]],
      [],
    ],
    read_checkpoint: [
      'read',
      `select revision, checkpoint_json from ${prefix}checkpoints where item_id = ?1 and relative_path = ?2`,
      [['text', false], ['text', false]],
      [['integer', false], ['text', false]],
    ],
    touch_item: [
      'write',
      `update ${prefix}items set updated_at = 'touched' where id = ?1`,
      [['text', false]],
      [],
    ],
  };
}

test('decodeSubmissionKinds validates executionWorkspace spec against declared statements', () => {
  const decode = (executionWorkspace: unknown, statements = VALID_STATEMENTS) =>
    decodeSubmissionKinds(
      [{kind: 'sample.bundle', instructions: 'Synthetic workspace instructions.\n', check: 'confirm_scope', executionWorkspace}],
      OPERATIONS,
      true,
      field => {throw new Error(field);},
      statements,
    );
  const failField = (executionWorkspace: unknown, statements = VALID_STATEMENTS): string => {
    try {
      decode(executionWorkspace, statements);
      return 'accepted';
    } catch (cause) {
      return (cause as Error).message;
    }
  };

  // Minimal valid declaration applies default fallbackFileKind and checkpointResourceKey.
  const minimal = decode(VALID_SPEC);
  assert.deepEqual(minimal[0]?.executionWorkspace, {
    ...VALID_SPEC,
    fallbackFileKind: 'other',
    checkpointResourceKey: 'resourceId',
  });

  // Full declaration with optional fields.
  const full = decode({
    ...VALID_SPEC,
    touchResourceStatement: 'touch_item',
    fileKindByExtension: {txt: 'text', md: 'markdown'},
    fallbackFileKind: 'binary',
    checkpointResourceKey: 'itemId',
  });
  assert.deepEqual(full[0]?.executionWorkspace, {
    ...VALID_SPEC,
    touchResourceStatement: 'touch_item',
    fileKindByExtension: {txt: 'text', md: 'markdown'},
    fallbackFileKind: 'binary',
    checkpointResourceKey: 'itemId',
  });

  // Rejects unknown keys and invalid statement contracts.
  assert.equal(failField({...VALID_SPEC, extra: true}), 'agent.submissionKinds[0].executionWorkspace');
  assert.equal(failField({...VALID_SPEC, listFilesStatement: 'missing'}), 'agent.submissionKinds[0].executionWorkspace.listFilesStatement');
  assert.equal(failField({...VALID_SPEC, listFilesStatement: 'list_files_write'}), 'agent.submissionKinds[0].executionWorkspace.listFilesStatement');
  assert.equal(failField({...VALID_SPEC, listFilesStatement: 'list_files_nullable_col'}), 'agent.submissionKinds[0].executionWorkspace.listFilesStatement');
  assert.equal(failField({...VALID_SPEC, upsertFileStatement: 'upsert_file_wrong_param'}), 'agent.submissionKinds[0].executionWorkspace.upsertFileStatement');
  assert.equal(failField({...VALID_SPEC, deleteFileStatement: 'delete_file_nullable_param'}), 'agent.submissionKinds[0].executionWorkspace.deleteFileStatement');
  assert.equal(failField({...VALID_SPEC, readCheckpointStatement: 'read_checkpoint_bad_cols'}), 'agent.submissionKinds[0].executionWorkspace.readCheckpointStatement');
  assert.equal(failField({...VALID_SPEC, touchResourceStatement: 'touch_item_read'}), 'agent.submissionKinds[0].executionWorkspace.touchResourceStatement');

  // Rejects malformed fileKindByExtension / fallbackFileKind / checkpointResourceKey.
  assert.equal(failField({...VALID_SPEC, fileKindByExtension: 'not-an-object'}), 'agent.submissionKinds[0].executionWorkspace.fileKindByExtension');
  assert.equal(failField({...VALID_SPEC, fileKindByExtension: {'.txt': 'text'}}), 'agent.submissionKinds[0].executionWorkspace.fileKindByExtension');
  assert.equal(failField({...VALID_SPEC, fileKindByExtension: {TXT: 'text'}}), 'agent.submissionKinds[0].executionWorkspace.fileKindByExtension');
  assert.equal(failField({...VALID_SPEC, fileKindByExtension: {txt: 'INVALID'}}), 'agent.submissionKinds[0].executionWorkspace.fileKindByExtension');
  assert.equal(failField({...VALID_SPEC, fileKindByExtension: Object.fromEntries(Array.from({length: 129}, (_, i) => [`e${i}`, 'text']))}),
    'agent.submissionKinds[0].executionWorkspace.fileKindByExtension');
  assert.equal(failField({...VALID_SPEC, fallbackFileKind: '1bad'}), 'agent.submissionKinds[0].executionWorkspace.fallbackFileKind');
  assert.equal(failField({...VALID_SPEC, checkpointResourceKey: 'bad-key'}), 'agent.submissionKinds[0].executionWorkspace.checkpointResourceKey');
});

test('AppStore.openWithPaths wires plugin executionWorkspaceSource on open transactions with policy restoration', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, 'sample-ws'), 'sample-ws', workspacePackageMigrations('sample_ws__'), {
    backend: PASSIVE_BACKEND,
    capability: 'sample.workspace',
    bundleStatements: true,
    statements: workspacePackageStatements('sample_ws__'),
    operations: [['confirm_scope', 'read']],
    agent: {
      submissionKinds: [{
        kind: 'sample.bundle',
        instructions: 'Synthetic execution workspace kind.\n',
        check: 'confirm_scope',
        executionWorkspace: {
          ...VALID_SPEC,
          touchResourceStatement: 'touch_item',
          fileKindByExtension: {txt: 'text', md: 'markdown'},
          fallbackFileKind: 'other',
          checkpointResourceKey: 'itemId',
        },
      }],
    },
  });

  const runtime = await openNoteProjectionRuntime();
  const catalog = new RuntimePluginCatalog(f.packages);
  const service = new PluginDataService(catalog);
  const listing = await catalog.discover();
  const pluginData = (await Promise.all(listing.packages.map(pkg => service.declaration(pkg.packageKey, pkg, {lazyResources: true})))).filter(item => item !== undefined);
  assert.equal(pluginData[0]?.statements.size, 0, 'lazyResources startup must defer loading statements until first execution');
  const store = await AppStore.openWithPaths(
    {dataDirectory: f.data, agentConfigurationDirectory: join(f.root, 'configuration')},
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: runtime, pluginData}),
  );
  f.closers.push(async () => {
    await service.shutdown();
    await store.sharedAgentConnection().close();
    await catalog[Symbol.asyncDispose]();
    runtime.close();
  });

  const execSource = store.executionWorkspaceSource();
  assert.ok(execSource !== null, 'production AppStore.openWithPaths must wire plugin executionWorkspaceSource');
  assert.ok(store.workspaceCheckpointSource() !== null);

  const resourceId = randomUUID();
  const contentA = 'hello workspace\n';
  const hashA = sha(contentA);
  const versionA = {sha256: hashA, byte_size: BigInt(Buffer.byteLength(contentA)), executable: false};

  const contentA2 = 'updated workspace content\n';
  const hashA2 = sha(contentA2);
  const versionA2 = {sha256: hashA2, byte_size: BigInt(Buffer.byteLength(contentA2)), executable: false};

  const contentBin = 'binary-ish payload';
  const versionBin = {sha256: sha(contentBin), byte_size: BigInt(Buffer.byteLength(contentBin)), executable: false};

  // Seed parent item row directly on Core connection.
  await store.query(async db => {
    await db.run(`insert into sample_ws__items (id, updated_at) values (?1, 'initial')`, [resourceId]);
  });

  // Writes outside an active transaction must fail with 'unavailable' and restore policy.
  await store.query(async db => {
    await assert.rejects(() => execSource.registerCreated(db, resourceId, 'docs/intro.txt', versionA), err => err === 'unavailable');
    await assert.rejects(() => execSource.updateRegistered(db, resourceId, 'docs/intro.txt', versionA, versionA2), err => err === 'unavailable');
    // Core SQL must still succeed (policy restored to null).
    const row = await db.get('select count(*) as n from note_pages');
    assert.ok(row !== undefined);
  });

  // Run read/write/conflict/snapshot lifecycle on one open transaction.
  const guard = await store.connection();
  try {
    await guard.raw.exec('begin immediate');

    // 1. Unregistered -> registerCreated -> conflict on duplicate registerCreated & checkUnregistered.
    await execSource.checkUnregistered(guard.raw, resourceId, 'docs/intro.txt');
    await execSource.registerCreated(guard.raw, resourceId, 'docs/intro.txt', versionA);
    await assert.rejects(() => execSource.checkUnregistered(guard.raw, resourceId, 'docs/intro.txt'), err => err === 'conflict');
    await assert.rejects(() => execSource.registerCreated(guard.raw, resourceId, 'docs/intro.txt', versionA), err => err === 'conflict');

    // Verify fileKind resolution and touchResourceStatement fired atomically inside the same tx.
    const createdRow = await guard.raw.get(`select file_kind, byte_size, sha256 from sample_ws__files where item_id = ?1 and relative_path = ?2`, [resourceId, 'docs/intro.txt']);
    assert.equal(createdRow?.file_kind, 'text');
    assert.equal(BigInt(createdRow?.byte_size as number | bigint), versionA.byte_size);
    assert.equal(createdRow?.sha256, versionA.sha256);
    const touched = await guard.raw.get(`select updated_at from sample_ws__items where id = ?1`, [resourceId]);
    assert.equal(touched?.updated_at, 'touched');

    // Verify fallbackFileKind on unknown extension.
    await execSource.registerCreated(guard.raw, resourceId, 'data.bin', versionBin);
    const binRow = await guard.raw.get(`select file_kind from sample_ws__files where item_id = ?1 and relative_path = ?2`, [resourceId, 'data.bin']);
    assert.equal(binRow?.file_kind, 'other');

    // 2. checkRegistered accepts exact & uppercase sha256, rejects stale hash/size/missing path.
    await execSource.checkRegistered(guard.raw, resourceId, 'docs/intro.txt', versionA);
    await execSource.checkRegistered(guard.raw, resourceId, 'docs/intro.txt', {...versionA, sha256: versionA.sha256.toUpperCase()});
    await assert.rejects(() => execSource.checkRegistered(guard.raw, resourceId, 'docs/intro.txt', {...versionA, sha256: '0'.repeat(64)}), err => err === 'conflict');
    await assert.rejects(() => execSource.checkRegistered(guard.raw, resourceId, 'docs/intro.txt', {...versionA, byte_size: versionA.byte_size + 1n}), err => err === 'conflict');
    await assert.rejects(() => execSource.checkRegistered(guard.raw, resourceId, 'missing.txt', versionA), err => err === 'conflict');

    // 3. updateRegistered rejects stale before, updates content preserving fileKind, and deletes on actual=null.
    await assert.rejects(() => execSource.updateRegistered(guard.raw, resourceId, 'docs/intro.txt', versionA2, versionA2), err => err === 'conflict');
    await execSource.updateRegistered(guard.raw, resourceId, 'docs/intro.txt', versionA, versionA2);
    await execSource.checkRegistered(guard.raw, resourceId, 'docs/intro.txt', versionA2);

    await execSource.updateRegistered(guard.raw, resourceId, 'data.bin', versionBin, null);
    await execSource.checkUnregistered(guard.raw, resourceId, 'data.bin');
    await assert.rejects(() => execSource.updateRegistered(guard.raw, resourceId, 'data.bin', versionBin, null), err => err === 'conflict');

    // 4. snapshot via AppStore.snapshotExecutionWorkspaceIn reads registered files & applies editor buffer overlay.
    const workspaceRoot = store.workspaceResourceDirectory();
    const sourceDir = join(workspaceRoot, resourceId, 'source');
    await mkdir(join(sourceDir, 'docs'), {recursive: true});
    await writeFile(join(sourceDir, 'docs/intro.txt'), contentA2, 'utf8');

    const editorText = 'in-memory editor draft\n';
    const editorSessionId = randomUUID();
    const editorRevision = randomUUID();
    const scope = {
      conversation_id: randomUUID(),
      turn_id: randomUUID(),
      environment_id: `sample.bundle:${resourceId}`,
      lease_id: randomUUID(),
    };
    const snapshot = await store.snapshotExecutionWorkspaceIn(
      guard.raw,
      workspaceRoot,
      scope,
      {
        resourceId,
        buffers: [{
          path: 'docs/intro.txt',
          expectedDiskSha256: hashA2,
          editor: {session_id: editorSessionId, revision: editorRevision},
          text: editorText,
        }],
      },
      () => {},
    );
    assert.equal(snapshot.manifest.files.length, 1);
    assert.equal(snapshot.manifest.files[0]?.file.path, 'docs/intro.txt');
    assert.equal(snapshot.manifest.files[0]?.file.version.sha256, createHash('sha256').update(editorText).digest('hex'));
    assert.equal(snapshot.manifest.files[0]?.source.editor?.session_id, editorSessionId);
    assert.equal(Buffer.from(snapshot.inputs[0]!.bytes).toString('utf8'), editorText);

    // Snapshot rejects drifted disk hash with 'conflict'.
    await writeFile(join(sourceDir, 'docs/intro.txt'), 'drifted disk text\n', 'utf8');
    await assert.rejects(
      () => store.snapshotExecutionWorkspaceIn(guard.raw, workspaceRoot, scope, {resourceId, buffers: []}, () => {}),
      err => err === 'conflict',
    );

    // Core SQL still works inside the same transaction after all plugin-policy calls.
    const coreRow = await guard.raw.get('select count(*) as n from note_pages');
    assert.ok(coreRow !== undefined);

    await guard.raw.exec('commit');
  } finally {
    if (guard.raw.inTransaction) await guard.raw.exec('rollback');
    await guard.close();
  }

  // 5. readCheckpoint: missing -> null; valid with checkpointResourceKey mapping -> CheckpointRecord; invalid -> 'conflict'.
  const opId = randomUUID();
  const convId = randomUUID();
  const reqId = randomUUID();
  const validCheckpoint = {
    schemaVersion: 1,
    itemId: resourceId,
    relativePath: 'docs/intro.txt',
    version: 5,
    content: 'editor content',
    reviewBaseline: 'baseline content',
    savedSha256: hashA2,
    savedVersion: 4,
    operations: [{operationId: opId, conversationId: convId, requestId: reqId, resultSha256: hashA2}],
    saveIntent: null,
    editorReceipt: {operationId: opId, sessionId: randomUUID(), revision: randomUUID(), text: 'editor content', stateVersion: 5},
  };

  await store.query(async db => {
    assert.equal(await execSource.readCheckpoint(db, resourceId, 'docs/intro.txt'), null);

    await db.run(
      `insert into sample_ws__checkpoints (item_id, relative_path, revision, checkpoint_json) values (?1, ?2, ?3, ?4)`,
      [resourceId, 'docs/intro.txt', 3, JSON.stringify(validCheckpoint)],
    );
    const record = await execSource.readCheckpoint(db, resourceId, 'docs/intro.txt');
    assert.ok(record !== null);
    assert.equal(record.revision, 3n);
    assert.equal(record.checkpoint.resourceId, resourceId);
    assert.equal(record.checkpoint.relativePath, 'docs/intro.txt');
    assert.equal(record.checkpoint.version, 5n);
    assert.equal(record.checkpoint.savedVersion, 4n);
    assert.equal(record.checkpoint.editorReceipt?.stateVersion, 5n);

    // Null editorReceipt and omitted saveIntent (plugin checkpoint shape) normalize cleanly.
    const {saveIntent: _omittedSaveIntent, ...withoutSaveIntent} = validCheckpoint;
    await db.run(
      `update sample_ws__checkpoints set checkpoint_json = ?3 where item_id = ?1 and relative_path = ?2`,
      [resourceId, 'docs/intro.txt', JSON.stringify({...withoutSaveIntent, editorReceipt: null})],
    );
    const nullReceiptRecord = await execSource.readCheckpoint(db, resourceId, 'docs/intro.txt');
    assert.ok(nullReceiptRecord !== null);
    assert.equal(nullReceiptRecord.checkpoint.editorReceipt, null);
    assert.equal(nullReceiptRecord.checkpoint.saveIntent, null);

    // Explicit stateVersion: null inside editorReceipt normalizes to null stateVersion.
    await db.run(
      `update sample_ws__checkpoints set checkpoint_json = ?3 where item_id = ?1 and relative_path = ?2`,
      [resourceId, 'docs/intro.txt', JSON.stringify({
        ...validCheckpoint,
        editorReceipt: {...validCheckpoint.editorReceipt, stateVersion: null},
      })],
    );
    const nullStateVerRecord = await execSource.readCheckpoint(db, resourceId, 'docs/intro.txt');
    assert.ok(nullStateVerRecord !== null);
    assert.equal(nullStateVerRecord.checkpoint.editorReceipt?.stateVersion, null);

    // Unknown extra field rejected because DocumentCheckpointSerde has denyUnknown: true.
    await db.run(
      `update sample_ws__checkpoints set checkpoint_json = ?3 where item_id = ?1 and relative_path = ?2`,
      [resourceId, 'docs/intro.txt', JSON.stringify({...validCheckpoint, unexpectedField: 1})],
    );
    await assert.rejects(() => execSource.readCheckpoint(db, resourceId, 'docs/intro.txt'), err => err === 'conflict');

    // Mismatched itemId rejected.
    await db.run(
      `update sample_ws__checkpoints set checkpoint_json = ?3 where item_id = ?1 and relative_path = ?2`,
      [resourceId, 'docs/intro.txt', JSON.stringify({...validCheckpoint, itemId: randomUUID()})],
    );
    await assert.rejects(() => execSource.readCheckpoint(db, resourceId, 'docs/intro.txt'), err => err === 'conflict');

    // Both custom key and resourceId present -> rejected.
    await db.run(
      `update sample_ws__checkpoints set checkpoint_json = ?3 where item_id = ?1 and relative_path = ?2`,
      [resourceId, 'docs/intro.txt', JSON.stringify({...validCheckpoint, resourceId})],
    );
    await assert.rejects(() => execSource.readCheckpoint(db, resourceId, 'docs/intro.txt'), err => err === 'conflict');

    // Corrupt JSON -> rejected.
    await db.run(
      `update sample_ws__checkpoints set checkpoint_json = '{not-json' where item_id = ?1 and relative_path = ?2`,
      [resourceId, 'docs/intro.txt'],
    );
    await assert.rejects(() => execSource.readCheckpoint(db, resourceId, 'docs/intro.txt'), err => err === 'conflict');
  });
});

test('conflicting executionWorkspace declarations across ready plugins resolve to null', async t => {
  const f = await fixture(t);
  for (const [id, prefix, kind] of [
    ['sample-ws-a', 'sample_ws_a__', 'sample.alpha'],
    ['sample-ws-b', 'sample_ws_b__', 'sample.beta'],
  ] as const) {
    await writePackage(join(f.packages, id), id, workspacePackageMigrations(prefix), {
      backend: PASSIVE_BACKEND,
      capability: `${id}.cap`,
      statements: workspacePackageStatements(prefix),
      operations: [['confirm_scope', 'read']],
      agent: {
        submissionKinds: [{
          kind,
          instructions: 'Synthetic conflicting execution workspace kind.\n',
          check: 'confirm_scope',
          executionWorkspace: VALID_SPEC,
        }],
      },
    });
  }

  const runtime = await openNoteProjectionRuntime();
  const catalog = new RuntimePluginCatalog(f.packages);
  const service = new PluginDataService(catalog);
  const listing = await catalog.discover();
  const pluginData = (await Promise.all(listing.packages.map(pkg => service.declaration(pkg.packageKey)))).filter(item => item !== undefined);
  const store = await AppStore.openWithPaths(
    {dataDirectory: f.data, agentConfigurationDirectory: join(f.root, 'configuration')},
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: runtime, pluginData}),
  );
  f.closers.push(async () => {
    await service.shutdown();
    await store.sharedAgentConnection().close();
    await catalog[Symbol.asyncDispose]();
    runtime.close();
  });

  assert.equal(store.executionWorkspaceSource(), null);
});
