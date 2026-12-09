import {object, type JsonObject, type Mutable} from './original-values.mts';
import type {ContextNeed} from '../../../../src/agent/writing-context.mts';
/** Original context/workspace/tests.rs + tests/application.rs helpers; real producers, no Native replacement. */
import assert from 'node:assert/strict'; import {createHash} from 'node:crypto'; import type {TestContext} from 'node:test';
import {decodeJsonValue, encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Serde} from '@research-assistant/workbench-backend-sdk/serde';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import {DocumentCheckpointSerde, type CheckpointWrite} from '@research-assistant/workbench-backend-sdk/writing-checkpoint';
import type {SaveFileRequest} from '@research-assistant/workbench-backend-sdk/writing-project';
import type {Connection} from '../../../../src/storage/connection.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts'; import {AppStore} from '../../../../src/storage/app-store.mts';
import {Binding} from '../../../../src/runtime-plugins/project-files/context.mts';
import {WorkspaceSource} from '../../../../src/runtime-plugins/project-files/context/workspace/source.mts';
import type {RuntimePluginCatalog} from '../../../../src/runtime-plugins/index.mts';
import {WritingSubmissionService} from '../../../../src/agent/writing-submission.mts';
import * as workspaces from '../../../../src/agent/repository/execution-workspaces.mts';
import * as applications from '../../../../src/agent/repository/proposal-applications.mts';
import * as changeSets from '../../../../src/agent/repository/change-sets.mts';
import * as commands from '../../../../src/agent/writing-application-commands.mts';
import * as workspaceCommands from '../../../../src/agent/writing-workspace-commands.mts';
import * as preparation from '../../../../src/agent/writing-submission/workspace/preparation.mts';
import {fixture, request, type WritingTestFixture as Fixture} from './writing-context-original-fixture.mts';
import {packages, NativePreviewService, fs, join, exists, v4, rows, count} from './foundation-original-fixture.mts';
const digest = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
type FixtureFileRequest = {kind: 'Create' | 'Save'; request: SaveFileRequest} | {kind: 'Checkpoint'; call: {kind: 'Save'; write: CheckpointWrite}};
async function operateFiles(store: AppStore, _service: unknown, _catalog: RuntimePluginCatalog, _key: string, manuscriptId: string, request: FixtureFileRequest): Promise<void> {
  if (request.kind !== 'Checkpoint') {
    const {relativePath, content, expectedSha256} = request.request;
    const sha = await store.manuscriptFiles(manuscriptId).save(relativePath, content, expectedSha256 ?? null);
    const guard = await store.connection();
    try {
      await guard.raw.run(
        "insert into manuscript_files (manuscript_id, relative_path, file_kind, byte_size, sha256, modified_at) values (?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) on conflict(manuscript_id, relative_path) do update set file_kind = excluded.file_kind, byte_size = excluded.byte_size, sha256 = excluded.sha256, modified_at = excluded.modified_at",
        [manuscriptId, relativePath, 'tex', BigInt(Buffer.byteLength(content)), sha],
      );
    } finally {await guard[Symbol.asyncDispose]();}
    return;
  }
  const {write} = request.call;
  const nextRev = write.expectedRevision === null ? 1n : write.expectedRevision + 1n;
  const json = Buffer.from(DocumentCheckpointSerde.encode(write.checkpoint)).toString('utf8');
  const guard = await store.connection();
  try {
    await guard.raw.run(
      "insert into writing_document_checkpoints (manuscript_id, relative_path, revision, checkpoint_json, updated_at) values (?1, ?2, ?3, ?4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) on conflict(manuscript_id, relative_path) do update set revision = excluded.revision, checkpoint_json = excluded.checkpoint_json, updated_at = excluded.updated_at",
      [write.checkpoint.manuscriptId, write.checkpoint.relativePath, nextRev, json],
    );
  } finally {await guard[Symbol.asyncDispose]();}
}
export {AppStore, Binding, WorkspaceSource, WritingSubmissionService, commands, workspaceCommands, preparation, workspaces, applications, changeSets, operateFiles, fs, join, exists, v4, digest, rows, count};
export type {Fixture, SubmissionRecord, Connection};
export const macos = process.platform !== 'darwin';
export const wire = <T,>(serde: Serde<T>, value: T): JsonObject => object(decodeJsonValue(serde.encode(value)));
export async function errorWire(body: () => Promise<unknown>): Promise<JsonValue> {try {await body();} catch (cause) {assert.ok(cause instanceof workspaceCommands.Error); return decodeJsonValue(workspaceCommands.ErrorSerde.encode(cause));} assert.fail('original operation must reject');}
export async function db<T>(f: Fixture, action: (connection: Connection) => Promise<T>): Promise<T> {const guard = await f.store.connection(); try {return await action(guard.raw);} finally {await guard[Symbol.asyncDispose]();}}
export async function errorObject(body: () => Promise<unknown>): Promise<JsonObject> {return object(await errorWire(body));}
export function input(t: TestContext) {return inputWithScope(t, false);}
export async function inputWithScope(t: TestContext, dynamic: boolean): Promise<readonly [Fixture, SubmissionRecord, Binding]> {
  const {catalog, key} = await packages(), binding = new Binding(new NativePreviewService(catalog), catalog, key), f = await fixture(t, true); await db(f, migrate);
  f.store = f.store.withoutStaticWritingContextSources().withoutStaticWritingWorkspaceSource().withoutStaticWritingCompileSources().withNativeWritingContext(binding.clone());
  const intent = request(f, v4()); if (dynamic) intent.resources = [{kind: 'manuscript', resourceId: f.manuscript, newMemberAccess: 'readWrite', groupAccess: 'readWrite', parts: []}];
  const prepared = await WritingSubmissionService.fromAppStore(f.store).prepare(f.models, intent); return [f, prepared.record, binding];
}
export function scope(f: Fixture, record: SubmissionRecord): Mutable<workspaceCommands.Scope> {return new workspaceCommands.Scope(record.conversation_id, record.request_id, f.manuscript, record.context_snapshot_id);}
import {confirmedScope as confirmed} from '../../../contracts/package-kind-fixture.mts';
export {confirmed};
export async function absent(f: Fixture, record: SubmissionRecord): Promise<void> {await db(f, async connection => {assert.equal(connection.inTransaction, false); assert.equal(await workspaces.read(connection, record.conversation_id, record.request_id, confirmed(f.manuscript)), null);}); assert.equal(await exists(f.store.agentWorkspaceDirectory()), false);}
export async function rejected(store: AppStore, f: Fixture, record: SubmissionRecord, code: string): Promise<JsonObject> {const value = await errorObject(() => workspaceCommands.prepare(store, {scope: scope(f, record), buffers: []})); assert.equal(value.code, code); assert.equal(value.conversationId, record.conversation_id); assert.equal(value.manuscriptId, f.manuscript); assert.equal(value.operationId, record.request_id); await absent(f, record); return value;}
export async function attempt(f: Fixture, record: SubmissionRecord, source: WorkspaceSource) {source.begin(); return preparation.prepare<ContextNeed>(f.store, {conversation_id: record.conversation_id, request_id: record.request_id, manuscript_id: f.manuscript}, record.context_snapshot_id, f.manuscript, (connection, root, identity) => source.capture(connection, root, identity));}
export function need<P>(result: preparation.Attempt<P>): P {if (result.kind === 'Need') return result.input; assert.fail('expected source pause before file creation');}
export function missing(f: Fixture, binding: Binding): AppStore {return f.store.clone().withNativeWritingContext(new Binding(binding.service, binding.catalog, '0'.repeat(64)));}
export async function proposal(t: TestContext): Promise<readonly [Fixture, Binding, commands.Scope]> {
  const [f, record, binding] = await input(t); await fs.mkdir(f.store.contentDirectory(), {recursive: true});
  await operateFiles(f.store.clone(), binding.service, binding.catalog, binding.packageKey, f.manuscript, {kind: 'Create', request: {manuscriptId: f.manuscript, relativePath: 'remove.tex', content: 'Retained original', expectedSha256: null}});
  const service = WritingSubmissionService.fromAppStore(f.store), receipt = {conversation_id: record.conversation_id, request_id: record.request_id, manuscript_id: f.manuscript}, copy = await service.prepareWorkspace(receipt, record.context_snapshot_id, {manuscriptId: f.manuscript, buffers: []}), root = await copy.lease.workingDirectory();
  await fs.writeFile(join(root, 'main.tex'), 'Revised manuscript'); await fs.writeFile(join(root, 'new.tex'), 'Added manuscript'); await fs.unlink(join(root, 'remove.tex')); await copy.lease[Symbol.asyncDispose]();
  const changes = await service.reviewWorkspace(receipt, record.context_snapshot_id); assert.equal(changes.changes.length, 3); const proposalId = await service.publishWorkspaceChanges(changes.binding, changes.changes);
  return [f, binding, {conversationId: record.conversation_id, manuscriptId: f.manuscript, proposalId, operationId: v4()}];
}
export async function state(store: AppStore, scope: commands.Scope): Promise<JsonObject> {return wire(commands.ResponseSerde, await commands.execute(store, {action: 'read', scope}));}
export function applicationScope(scope: commands.Scope): applications.ApplicationScope {return {conversation: scope.conversationId, manuscript: scope.manuscriptId, proposal: scope.proposalId, operation: scope.operationId};}
export async function recovery(store: AppStore, scope: commands.Scope): Promise<void> {const guard = await store.connection(); try {await guard.raw.exec('begin'); await applications.requireRecoveryIn(guard.raw, applicationScope(scope),confirmed(applicationScope(scope))); await guard.raw.exec('commit');} finally {await guard[Symbol.asyncDispose]();}}
export async function sourceError(body: () => Promise<unknown>, scope: commands.Scope): Promise<void> {const value = await errorObject(body); assert.equal(value.code, 'plugin_host_package_unavailable'); assert.equal(value.conversationId, scope.conversationId); assert.equal(value.manuscriptId, scope.manuscriptId); assert.equal(value.operationId, scope.operationId);}
export async function begin(store: AppStore, scope: commands.Scope): Promise<void> {await commands.execute(store, {action: 'begin', scope, buffers: []});}
export function apply(store: AppStore, scope: commands.Scope, path: string) {return commands.execute(store, {action: 'applyDisk', scope, path});}
export function sourceRoot(f: Fixture): string {return join(f.store.manuscriptDirectory(), f.manuscript, 'source');}
export async function partialEditor(t: TestContext): Promise<readonly [Fixture, Binding, commands.Scope, string, string]> {
  const [f, binding, scope] = await proposal(t), session = v4(), revision = v4(), diskSha = digest('Frozen manuscript');
  await commands.execute(f.store, {action: 'begin', scope, buffers: [{path: 'main.tex', expectedDiskSha256: diskSha, sessionId: session, revision, text: 'Frozen manuscript'}]});
  const dispatched = await commands.execute(f.store, {action: 'prepareEditor', scope, current: {path: 'main.tex', sessionId: session, revision, text: 'Frozen manuscript'}}); assert.equal(dispatched.kind, 'edit'); if (dispatched.kind !== 'edit') assert.fail('editor dispatch'); assert.equal(dispatched.expected.sessionId, session); assert.equal(dispatched.expected.revision, revision); assert.equal(dispatched.expected.text, 'Frozen manuscript'); assert.equal(dispatched.text, 'Revised manuscript');
  const resultRevision = v4(); await commands.execute(f.store, {action: 'confirmEditor', scope, actual: {path: 'main.tex', sessionId: session, revision: resultRevision, text: 'Revised manuscript'}}); assert.deepEqual(await fs.readFile(join(sourceRoot(f), 'main.tex')), Buffer.from('Frozen manuscript'));
  await operateFiles(f.store.clone(), binding.service, binding.catalog, binding.packageKey, f.manuscript, {kind: 'Save', request: {manuscriptId: f.manuscript, relativePath: 'main.tex', content: 'Revised manuscript', expectedSha256: diskSha}}); assert.deepEqual(await fs.readFile(join(sourceRoot(f), 'main.tex')), Buffer.from('Revised manuscript')); await apply(f.store, scope, 'remove.tex'); return [f, binding, scope, session, resultRevision];
}
export async function appliedEditor(t: TestContext) {const result = await partialEditor(t), [f, , scope] = result, reply = wire(commands.ResponseSerde, await apply(f.store, scope, 'new.tex')); assert.equal(reply.status, 'applied'); return result;}
export async function applied(t: TestContext) {const result = await proposal(t), [f, , scope] = result; await begin(f.store, scope); for (const path of ['main.tex', 'remove.tex', 'new.tex']) await apply(f.store, scope, path); return result;}
export async function preserve(f: Fixture, binding: Binding, checkpoint: import('@research-assistant/workbench-backend-sdk/writing-checkpoint').DocumentCheckpoint, revision: bigint | null): Promise<void> {await operateFiles(f.store.clone(), binding.service, binding.catalog, binding.packageKey, f.manuscript, {kind: 'Checkpoint', call: {kind: 'Save', write: {expectedRevision: revision, checkpoint}}});}
export async function shutdown(f: Fixture, binding: Binding): Promise<void> {await binding.service.shutdown(); await f.store.sharedAgentConnection().shutdown();}
export async function unixIdentity(path: string, length = false) {const stat = await fs.stat(path, {bigint: true}); return length ? [stat.dev, stat.ino, stat.size, stat.mtimeNs / 1_000_000_000n, stat.mtimeNs % 1_000_000_000n] : [stat.dev, stat.ino, stat.mtimeNs / 1_000_000_000n, stat.mtimeNs % 1_000_000_000n];}
