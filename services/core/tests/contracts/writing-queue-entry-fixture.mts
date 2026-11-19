import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {TestContext} from 'node:test';
import {fixture as base, conversation, model} from './context-prepare-replay-fixture.mts';
import {WritingSubmissionService, WritingSubmissionError, type WritingSubmissionRequest} from '../../src/agent/writing-submission.mts';
import {WorkerRetention} from '../../src/agent/repository/catalog/worker-retention.mts';
import {WritingContextReader, type WritingContextRequest} from '../../src/agent/writing-context.mts';
import type {ContextText} from '@research-assistant/agent-core/submission';
import type {Connection} from '../../src/storage/connection.mts';
import type {Database} from '../../src/data-interface/database.mts';
import {Binding} from '../../src/runtime-plugins/writing-projects/context.mts';
import {NativePreviewService} from '../../src/runtime-plugins/native/index.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {AgentModelResolver, PreparedAgentModel, type AgentModelSelection} from '../../src/ai/agent-configuration.mts';
import {JsonCredentialStore} from '../../src/ai/credential.mts';
import type {QueuePreviewPrepareIntent, QueuePreviewPrepareSource} from '../../src/data-interface/sql-immediate/preview-prepare.mts';
import type {PrepareIntent, PrepareSource} from '../../src/agent/repository/input-queue/queued-compaction.mts';
import {queuePreviewIntent} from '../original/agent/writing-submission-original/queue-preview-request-original-helper.mts';
export {queuePreviewIntent, conversation};
export const manuscript = '10000000-0000-4000-8000-000000000003', input = '10000000-0000-4000-8000-000000000005';
const manuscriptText = 'Synthetic original manuscript', manuscriptHash = createHash('sha256').update(manuscriptText).digest('hex');
class Reader extends WritingContextReader {
  reads = 0;
  async selected(_db: Connection, _root: string, request: WritingContextRequest): Promise<readonly ContextText[]> {
    this.reads++; const text = manuscriptText, hash = manuscriptHash;
    return [{sourceId: 'writing:' + hash, kind: 'manuscript', resourceId: 'main.tex', revision: 'sha256:' + hash, text,
      anchor: JSON.stringify({manuscriptId: request.manuscriptId, diskSha256: hash, bufferRevision: null, startUtf16: null, endUtf16: null})}];
  }
  async currentFile(): Promise<readonly ContextText[]> {throw new Error('unexpected current file lookup');}
}
/** Finite source data only: Core still performs its real transaction and all queue decisions. */
class SelectedBinding extends Binding {
  error: WritingSubmissionError | Error | null = null;
  constructor(readonly reader: Reader) {const catalog = new RuntimePluginCatalog('.tmp/tests/unused-queue-entry-package'); super(new NativePreviewService(catalog), catalog, 'a'.repeat(64));}
  override async preview(database: Database, intent: QueuePreviewPrepareIntent, source: QueuePreviewPrepareSource, retention: WorkerRetention) {
    if (this.error) throw this.error;
    return retention.spawn(() => database.prepareQueuePreviewContext(intent, source, this.reader));
  }
  override async compact(database: Database, intent: PrepareIntent, source: PrepareSource, retention: WorkerRetention) {
    if (this.error) throw this.error;
    return retention.spawn(() => database.prepareQueuedCompactionContext(intent, source, this.reader));
  }
}
export async function fixture(t: TestContext) {
  const f = await base(t);
  await f.sql.run("insert into research_projects(id,title,summary,created_at) values('queue-entry-project','Synthetic','','now')");
  await f.sql.run("insert into manuscripts(id,project_id,title,root_path,created_at,updated_at) values(?1,'queue-entry-project','Synthetic','main.tex','now','now')", manuscript);
  await f.sql.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'manuscript',?2)", conversation, manuscript);
  await f.sql.run("insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,'main.tex','tex',?2,?3,'now')", manuscript, Buffer.byteLength(manuscriptText), manuscriptHash);
  const source = join(f.store.manuscriptDirectory(), manuscript, 'source'); await mkdir(source, {recursive: true}); await writeFile(join(source, 'main.tex'), manuscriptText);
  const reader = new Reader(), binding = new SelectedBinding(reader), retention = new WorkerRetention(), service = new WritingSubmissionService(f.store, null, retention, binding);
  t.after(() => retention[Symbol.asyncDispose]());
  const models = AgentModelResolver.fromAppStore(f.store, JsonCredentialStore.fromPath(f.store.contentDirectory() + '/unused-credentials.json'));
  const state: {calls: number; failure: unknown; selections: (AgentModelSelection | null)[]; beforeReturn: (() => Promise<void>) | null} = {calls: 0, failure: null, selections: [], beforeReturn: null};
  models.preview = async (host, selection) => {
    assert.equal(host, 'Writing'); state.calls++; state.selections.push(structuredClone(selection));
    if (state.failure !== null) throw state.failure; await state.beforeReturn?.();
    return new PreparedAgentModel(structuredClone(model[0]), null, null, '', 1000n, {kind: 'Preview', prepared: {account: conversation, wire: {async respond() {throw new Error('no model execution is authorized by this fixture');}}}});
  };
  function request(text = 'Explain'): WritingSubmissionRequest {return {conversationId: conversation, requestId: randomUUID(), text, context: {manuscriptId: manuscript, files: [{relativePath: 'main.tex', expectedDiskSha256: manuscriptHash, buffer: null, selection: null}]}, userInput: [], resources: [], retrieval: null, model: null, sessionConfig: null, turnConfig: null};}
  async function add(text = 'Explain') {return service.editInputQueueIntent(new (await import('../../src/data-interface/sql-immediate/queue-edit/types.mts')).QueueEditIntent(conversation, randomUUID(), 0n, null, {kind: 'manuscript', manuscriptId: manuscript}, {kind: 'add', input: {id: input, text, userInput: [], origin: null}}));}
  return Object.assign(f, {reader, binding, service, models, state, request, add});
}
