import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import {randomUUID, createHash} from 'node:crypto';
import {mkdtemp, mkdir, writeFile, rm, realpath, chmod} from 'node:fs/promises';
import {openSync} from 'node:fs';
import {join} from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from '../../src/storage/connection.mts';
import type {ExecutionWorkspaceSource} from '../../src/agent/execution-workspace-capture.mts';
import type {FileChange, FileVersion, WorkspaceIdentity} from '@research-assistant/agent-core/workspace';
import {FileIndex, IndexFailure} from '../../src/agent/execution-workspace-capture/index.mts';
import {fromFiles} from '../../src/agent/execution-workspace-capture/snapshot.mts';
import {NativeFile} from '../../src/agent/instructions/directory.mts';
import {DiskTarget, LeaseError} from '../../src/agent/workspace.mts';
import {Error as WorkspaceError} from '../../src/agent/workspace-submission/workspace.mts';
import {WorkspaceSubmissionError, WorkspaceNativeError} from '../../src/agent/workspace-submission.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {PreparedDiskChange, updateIndexWithSource} from '../../src/agent/workspace-submission/workspace/disk-mutation.mts';
import {DiskRestoration, checkPlan} from '../../src/agent/workspace-submission/workspace/disk-restoration.mts';
import {recoveryError} from '../../src/agent/workspace-submission/workspace/apply-disk.mts';
import {UndoCheckpointVersionSerde} from '../../src/agent/workspace-submission/workspace/undo-checkpoint.mts';

const hash = (bytes: string) => createHash('sha256').update(bytes).digest('hex');
const version: FileVersion = {sha256: hash('before'), byte_size: 6n, executable: false};
const original = () => new WorkspaceError('Lease', new LeaseError('Conflict'));
function source(run: (db: Connection, operation: string) => Promise<void>): ExecutionWorkspaceSource {
  return {
    snapshot: async () => {throw new Error('unexpected snapshot');}, readCheckpoint: async () => null,
    checkUnregistered: db => run(db, 'checkUnregistered'), checkRegistered: db => run(db, 'checkRegistered'),
    registerCreated: db => run(db, 'registerCreated'), updateRegistered: db => run(db, 'updateRegistered'),
  };
}
async function database(t: TestContext) {
  const db = new sqlite3.Database(':memory:'); t.after(() => db.close()); return db;
}
async function directory(t: TestContext) {
  const root = await realpath(await mkdtemp(join(process.cwd(), '.tmp/index-entry-')));
  t.after(() => rm(root, {recursive: true, force: true})); return root;
}
const operations = (index: FileIndex, db: Connection) => [
  () => index.checkUnregistered(db, 'manuscript', 'main.tex'),
  () => index.checkRegistered(db, 'manuscript', 'main.tex', version),
  () => index.registerCreated(db, 'manuscript', 'main.tex', version),
  () => index.updateRegistered(db, 'manuscript', 'main.tex', version, null),
];
function nativeSource() {
  const host = NativeHostError.new('source_unavailable', 'safe source diagnostic');
  host.packageKey = 'package'; host.instanceId = 'instance'; host.requestId = 'native-request';
  return {host, error: new IndexFailure('Source', host)};
}
function hostError(value: unknown): NativeHostError {
  assert.ok(value instanceof WorkspaceError); assert.equal(value.kind, 'Submission');
  assert.ok(value.original instanceof WorkspaceSubmissionError); assert.equal(value.original.kind, 'Native');
  assert.ok(value.original.original instanceof WorkspaceNativeError); return value.original.original.original;
}

test('file index clone retains its exact source and SQL connection for every original operation', async t => {
  const db = await database(t), seen: string[] = [];
  const index = FileIndex.original(source(async (connection, operation) => {
    assert.equal(connection, db); assert.equal(connection.inTransaction, true); seen.push(operation);
  })), copy = index.clone(); assert.notEqual(copy, index);
  await db.exec('begin immediate'); for (const run of operations(copy, db)) await run();
  assert.deepEqual(seen, ['checkUnregistered', 'checkRegistered', 'registerCreated', 'updateRegistered']);
  assert.equal(db.inTransaction, true); await db.exec('rollback');
});

test('file index missing and finite source errors retain their Original owner', async t => {
  const db = await database(t);
  for (const [index, expected] of [[FileIndex.original(null), 'unavailable'], [FileIndex.original(source(async () => {throw 'conflict';})), 'conflict']] as const) {
    for (const run of operations(index, db)) await assert.rejects(run, cause => {
      assert.ok(cause instanceof IndexFailure); assert.equal(cause.kind, 'Original');
      assert.equal(cause.original, expected);
      return true;
    });
  }
});

test('file index preserves foreign thrown values rather than wrapping them as a writing enum', async t => {
  const db = await database(t);
  for (const thrown of [new Error('foreign'), undefined, Symbol('foreign'), {kind: 'Original'}, 'not-an-enum']) {
    const index = FileIndex.original(source(async () => {throw thrown;}));
    for (const run of operations(index.clone(), db)) await assert.rejects(run, cause => {assert.equal(cause, thrown); return true;});
  }
});

test('index error mapping keeps Original classification and exact Native request provenance', () => {
  const expected = original(); assert.equal(new IndexFailure('Original', 'budget').map(cause => {assert.equal(cause, 'budget'); return expected;}), expected);
  const {host, error} = nativeSource(); let mapped = false;
  assert.equal(hostError(error.map(() => {mapped = true; return original();})), host); assert.equal(mapped, false);
  assert.equal(host.requestId, 'native-request'); assert.equal(host.instanceId, 'instance');
});

test('index ACK and restoration map only IndexFailure, retaining native and foreign failures', async t => {
  const db = await database(t), {host, error} = nativeSource();
  for (const before of [version, null]) {
    const index = FileIndex.original(source(async () => {throw 'conflict';}));
    await assert.rejects(() => updateIndexWithSource(index, db, 'manuscript', 'main.tex', before, version), cause => cause instanceof WorkspaceError && cause.kind === 'Storage');
    const native = FileIndex.original(source(async () => {throw error;}));
    await assert.rejects(() => updateIndexWithSource(native, db, 'manuscript', 'main.tex', before, version), cause => hostError(cause) === host);
  }
  for (const thrown of [new Error('foreign'), undefined, {map: () => original()}]) {
    const index = FileIndex.original(source(async () => {throw thrown;}));
    await assert.rejects(() => updateIndexWithSource(index, db, 'manuscript', 'main.tex', version, version), cause => {assert.equal(cause, thrown); return true;});
    for (const checkOnly of [false, true]) await assert.rejects(() => new DiskRestoration(index, version, checkOnly, version).updateIndex(db, 'manuscript', 'main.tex'), cause => {assert.equal(cause, thrown); return true;});
  }
});

test('restoration probes distinguish Original mismatch from Native source and foreign failure', async t => {
  const db = await database(t), root = await directory(t); await writeFile(join(root, 'main.tex'), 'before');
  await using target = await DiskTarget.open(root, 'main.tex'); const change: FileChange = {kind: 'modified', path: 'main.tex', before: version, after: version, source: null};
  const mismatch = FileIndex.original(source(async () => {throw 'conflict';}));
  await assert.rejects(() => checkPlan(mismatch, db, 'manuscript', randomUUID(), target, version, change, 'pending'), cause => cause instanceof LeaseError && cause.code === 'Conflict');
  const {host, error} = nativeSource(), native = FileIndex.original(source(async () => {throw error;}));
  await assert.rejects(() => checkPlan(native, db, 'manuscript', randomUUID(), target, version, change, 'pending'), cause => hostError(cause) === host);
  const foreign = {kind: 'Original'}, index = FileIndex.original(source(async () => {throw foreign;}));
  await assert.rejects(() => checkPlan(index, db, 'manuscript', randomUUID(), target, version, change, 'pending'), cause => {assert.equal(cause, foreign); return true;});
});

test('prepared physical mutation clones its source index and retains unknown Native save outcome', async t => {
  const root = await directory(t), db = await database(t), seen: string[] = [];
  const index = FileIndex.original(source(async (_db, operation) => {seen.push(operation);}));
  const mutation = new PreparedDiskChange(index, await DiskTarget.open(root, 'main.tex'), null, version, null);
  try {const copy = mutation.index(); assert.notEqual(copy, index); await copy.checkUnregistered(db, 'manuscript', 'main.tex'); assert.deepEqual(seen, ['checkUnregistered']);}
  finally {await mutation.close();}
  const {host, error} = nativeSource(), mapped = error.map(original); assert.equal(recoveryError(mapped), mapped);
  assert.deepEqual(host.saveOutcome, {status: 'unknown'}); assert.deepEqual(host.toJSON().saveOutcome, {status: 'unknown'}); assert.equal(host.requestId, 'native-request');
  assert.equal(recoveryError(new WorkspaceError('Storage')).kind, 'RecoveryRequired');
});

test('checkpoint proof decoder retains strict original camelCase u64 fields', () => {
  const decode = (value: string) => UndoCheckpointVersionSerde.decode(Buffer.from(value));
  assert.deepEqual(decode('{"path":"main.tex","revision":18446744073709551615,"stateVersion":0}'), {path: 'main.tex', revision: 18446744073709551615n, stateVersion: 0n});
  for (const invalid of ['{"path":"main.tex","revision":-1,"stateVersion":0}', '{"path":"main.tex","revision":1,"stateVersion":18446744073709551616}', '{"path":"main.tex","revision":1}', '{"path":"main.tex","revision":1,"state_version":0}', '{"path":"main.tex","revision":1,"stateVersion":0,"extra":true}']) assert.throws(() => decode(invalid));
  for (const input of ['{"path":"main.tex","revision":1,"stateVersion":2,"extra":0}', '{"path":"main.tex","revision":-1,"stateVersion":2}', '{"path":"main.tex","revision":18446744073709551616,"stateVersion":2}', '{"path":"main.tex","revision":1}', '{"path":"main.tex","revision":1,"state_version":2}']) assert.throws(() => decode(input));
});

test('registered capture retains mutable construction, byte ordering, exact stat modes and source hashes', async t => {
  const root = await directory(t), workspaceResource = randomUUID(), source = join(root, workspaceResource, 'source'); await mkdir(source, {recursive: true});
  await writeFile(join(source, 'z.tex'), 'disk'); await writeFile(join(source, 'a.tex'), 'first'); await chmod(join(source, 'z.tex'), 0o700);
  await using file = new NativeFile(openSync(join(source, 'z.tex'), 'r'));
  const ordinary = await file.stat(), exact = await file.stat({bigint: true});
  const size: bigint = exact.size; assert.equal(size, 4n); assert.equal(typeof ordinary.size, 'number'); assert.equal(exact.mode & 0o111n, 0o100n);
  const identity: WorkspaceIdentity = {lease_id: randomUUID(), conversation_id: randomUUID(), turn_id: randomUUID(), environment_id: randomUUID()};
  const snapshot = await fromFiles(root, identity, {manuscriptId: workspaceResource, buffers: []}, [
    {manuscriptId: workspaceResource, relativePath: 'z.tex', kind: 'tex', sizeBytes: 4n, sha256: hash('disk'), modifiedAt: 'fixture'},
    {manuscriptId: workspaceResource, relativePath: 'a.tex', kind: 'tex', sizeBytes: 5n, sha256: hash('first'), modifiedAt: 'fixture'},
  ]);
  assert.deepEqual(snapshot.manifest.files.map(file => file.file.path), ['a.tex', 'z.tex']);
  assert.equal(snapshot.manifest.files[1]?.file.version.executable, true);
  assert.equal(snapshot.manifest.files[1]?.source?.revision, `sha256:${hash('disk')}`);
  assert.deepEqual(snapshot.inputs.map(file => Buffer.from(file.bytes).toString()), ['disk', 'first']);
});
