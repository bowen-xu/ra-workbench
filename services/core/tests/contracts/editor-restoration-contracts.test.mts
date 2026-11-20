import assert from 'node:assert/strict';
import path from 'node:path';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {NativePreviewService} from '../../src/runtime-plugins/native/index.mts';
import {Binding} from '../../src/runtime-plugins/writing-projects/context.mts';
import {WorkspaceSource} from '../../src/runtime-plugins/writing-projects/context/workspace/source.mts';
import {PreparedEditorRestoration} from '../../src/agent/writing-submission/workspace/restore-editor.mts';
import type {EditorObservation} from '../../src/agent/writing-submission/workspace/apply-editor.mts';
import type {StoredApplication, EditorRestoration} from '../../src/agent/repository/proposal-applications.mts';
import {Flow} from '../../src/ai/structured-resource-validation/flow.mts';
import {WritingSubmissionService} from '../../src/agent/writing-submission.mts';
import {executeFor, type Request} from '../../src/agent/writing-application-commands/restoration.mts';
import {fixture} from './attachment-pdf-execution-fixture.mts';

function source(current: EditorObservation) {
  const catalog = new RuntimePluginCatalog(path.resolve('.tmp/editor-restoration-unused'));
  return WorkspaceSource.editor(new Binding(new NativePreviewService(catalog), catalog, 'e'.repeat(64)), randomUUID(), current);
}
function current(): EditorObservation {return {path: 'main.tex', version: {session_id: randomUUID(), revision: randomUUID()}, text: 'owned current 中文\r\n'};}
function application(): StoredApplication {return {operation_id: randomUUID(), proposal_id: randomUUID(), status: 'recovery_required', files: []};}

test('a paused editor preparation retains the original observation for retry and consumes it after dispatch', async () => {
  const observation = current(), owner = source(observation), pause = Flow.need({kind: 'synthetic source pause'}), restore = randomUUID();
  await assert.rejects(owner.prepareEditor(restore, async observed => {assert.equal(observed, observation); throw pause;}), cause => cause === pause);
  const admitted = await owner.prepareEditor(restore, async observed => {assert.equal(observed, observation); return PreparedEditorRestoration.dispatch('restored 中文\r\n');});
  assert.equal(admitted.kind, 'Dispatch'); assert.ok(admitted.kind === 'Dispatch');
  assert.equal(admitted.value.expected, observation); assert.equal(admitted.value.operation, restore); assert.equal(admitted.value.text, 'restored 中文\r\n');
  await assert.rejects(owner.prepareEditor(restore, async () => {throw new Error('must not run twice');}), /retains its observation/u);
});

test('an existing restoration admission preserves its frozen application and receipt identities', async () => {
  const observation = current(), saved = application(), receipt: EditorRestoration = {id: randomUUID(), expected: observation.version, result_revision: null};
  const admitted = await source(observation).prepareEditor(receipt.id, async () => PreparedEditorRestoration.existing(saved, receipt));
  assert.equal(admitted.kind, 'Existing'); assert.ok(admitted.kind === 'Existing');
  assert.equal(admitted.application, saved); assert.equal(admitted.restoration, receipt);
});

test('the real restoration command projects application and inverse readbacks through their own branches', async t => {
  const f = await fixture(t), service = new WritingSubmissionService(f.store), observation = current(), saved = application();
  const scope = {conversationId: randomUUID(), manuscriptId: randomUUID(), proposalId: saved.proposal_id, operationId: saved.operation_id};
  const receipt: EditorRestoration = {id: randomUUID(), expected: observation.version, result_revision: randomUUID()};
  t.mock.method(WritingSubmissionService, 'fromAppStore', () => service);
  const direct = t.mock.method(service, 'readEditorRestoration', async () => [saved, receipt] as const);
  const inverse = t.mock.method(service, 'readUndoEditorRestoration', async () => [{original_operation: 'original', application: saved, changes: []}, receipt] as const);
  const request: Request = {action: 'read', scope, path: observation.path};
  const result = await executeFor(f.store, request, null);
  assert.equal(result.kind, 'state'); assert.ok(result.kind === 'state'); assert.ok(result.application.kind === 'state'); assert.equal(result.application.status, 'recoveryRequired');
  assert.deepEqual(result.restoration, {id: receipt.id, sessionId: receipt.expected.session_id, expectedRevision: receipt.expected.revision, resultRevision: receipt.result_revision});
  assert.deepEqual(await executeFor(f.store, request, {conversation: scope.conversationId, manuscript: scope.manuscriptId, proposal: scope.proposalId, operation: randomUUID()}), result);
  assert.equal(direct.mock.callCount(), 1); assert.equal(inverse.mock.callCount(), 1);
});
