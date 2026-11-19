import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import type {TestContext} from 'node:test';
import type {Input, Decision} from '@research-assistant/workbench-backend-sdk/writing-project';
import type {ContextText} from '@research-assistant/agent-core/submission';
import {fixture as base, hash} from './writing-project-lifecycle-fixture.mts';
import {statements} from './writing-file-recovery-fixture.mts';
import {extra} from './writing-context-orchestration-resources.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {Binding} from '../../src/runtime-plugins/writing-projects/context.mts';
import {WritingSubmissionError, WritingNativeError} from '../../src/agent/writing-submission.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/index.mts';
import {WorkerRetention} from '../../src/agent/repository/catalog/worker-retention.mts';
import {WorkspaceSource} from '../../src/runtime-plugins/writing-projects/context/workspace/source.mts';
import {withSource} from '../../src/runtime-plugins/writing-projects/context/workspace.mts';
import type {Connection} from '../../src/storage/connection.mts';
export function native(cause: unknown, code: string): NativeHostError {
  assert.ok(cause instanceof WritingSubmissionError); assert.equal(cause.kind, 'Native'); assert.ok(cause.original instanceof WritingNativeError);
  assert.equal(cause.original.original.code, code); return cause.original.original;
}
export async function fixture(t: TestContext) {
  const f = await base(t), binding = new Binding(f.service, f.catalog, f.key), operation = randomUUID();
  const store = await AppStore.forTestDatabase(f.database, path.join(f.directory, 'objects'));
  await f.db.run("insert into manuscript_files values(?1,'main.tex','tex',15,?2,'original')", f.id, hash('original source'));
  const resource = f.catalog.resource.bind(f.catalog);
  t.mock.method(f.catalog, 'resource', async (key: string, name: string) => {
    const bytes = {...statements, ...extra}[name.replace(/^data\//u, '')];
    if (bytes !== undefined) {assert.equal(key, f.key); return {bytes: Buffer.from(bytes), mimeType: 'text/plain'};}
    return resource(key, name);
  });
  const source: ContextText = {sourceId: 'writing:' + hash(f.id + '/main.tex'), kind: 'manuscript', resourceId: 'main.tex', revision: 'sha256:' + hash('original source'), text: 'original source',
    anchor: JSON.stringify({manuscriptId: f.id, diskSha256: hash('original source'), bufferRevision: null, startUtf16: null, endUtf16: null})};
  async function decide(input: Input): Promise<Decision> {
    if (input.kind === 'prepareAgentFileChanges') return {kind: 'agentFileChangesPrepared', policies: [{relativePath: 'main.tex', fileKind: 'tex', editable: true}]};
    if (input.kind === 'listFiles') return {kind: 'files', files: [{manuscriptId: f.id, relativePath: 'main.tex', kind: 'tex', sizeBytes: 15n, sha256: hash('original source'), modifiedAt: 'original'}]};
    if (input.kind === 'context') {
      switch (input.input.phase) {
        case 'currentFile': return {kind: 'context', decision: {phase: 'currentFile', request: {manuscriptId: f.id, files: [{relativePath: 'main.tex', expectedDiskSha256: hash('original source'), buffer: null, selection: null}]}}};
        case 'validate': return {kind: 'context', decision: {phase: 'validated'}};
        case 'project': return {kind: 'context', decision: {phase: 'projectAccepted'}};
        case 'registered': return {kind: 'context', decision: {phase: 'registered'}};
        case 'materialize': return {kind: 'context', decision: {phase: 'materialized', source, usedBytes: 15n}};
      }
    }
    throw new Error('unexpected finite input ' + input.kind);
  }
  f.setDecide(decide);
  async function runSource<T>(current: WorkspaceSource, attempt: (s: WorkspaceSource, db: Connection) => Promise<T>) {
    await using retention = new WorkerRetention();
    return await withSource(binding, store, current, retention, async (_store, s) => f.database.withGuard(async guard => {
      await guard.raw.exec('begin immediate');
      try {const value = await attempt(s, guard.raw); await guard.raw.exec('commit'); return value;}
      catch (cause) {await guard.raw.exec('rollback'); throw cause;}
    }));
  }
  t.after(() => f.service.shutdown());
  return Object.assign(f, {binding, store, operation, source, decide, resource, runSource});
}
