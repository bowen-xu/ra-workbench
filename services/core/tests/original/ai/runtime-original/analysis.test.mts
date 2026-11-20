/** Entire analysis_support/runner.rs branch/host/lease fixture and original regression. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {startWorkflow, type AnalysisHost, type PreparedWorkflow} from '../../../../src/ai/analysis-support/runner.mts';
import type {PaperAnalysisStartDraft, PaperAnalysisWorkflow, DoclingPaperOverviewDraft} from '../../../../src/ai/paper-analysis-contracts.mts';
import {PaperAnalysisWorkflowManager} from '../../../../src/runtime-plugins/literature-analysis/manager.mts';
import {CancellationSignal} from '../../../../src/ai/provider/cancellation.mts';
import {AiError, AiCommandError} from '../../../../src/ai/error.mts';
type Branch = 'Before' | 'After' | 'CreateUnknown' | 'TerminalUnknown' | 'Failure' | 'Success';
const nil = '00000000-0000-0000-0000-000000000000';
function workflow(): PaperAnalysisWorkflow {return {id: 'workflow', activeClientRequestId: null, conversationId: nil, paperId: 'paper', contextSnapshotId: 'snapshot', status: 'preparing',
  providerId: 'fixture', modelId: 'fixture', reasoningEffort: null, promptSetVersion: 'version', activeTurnKind: null, revision: 1n, supersedesWorkflowId: null,
  createdAt: 'now', updatedAt: 'now', completedAt: null, turns: []};}
class Host implements AnalysisHost {
  readonly events: string[] = [];
  constructor(readonly branch: Branch, readonly signal: CancellationSignal, readonly manager: PaperAnalysisWorkflowManager) {}
  stage(name: string): void {assert.equal(this.manager.activeRequest('paper'), 'request'); assert.throws(() => this.manager.registerForPaper('other', 'paper')); this.events.push(name);}
  async prepareSources(draft: PaperAnalysisStartDraft): Promise<void> {assert.equal(draft.clientRequestId, 'request'); this.stage('sources');}
  async prepare(_draft: PaperAnalysisStartDraft): Promise<PreparedWorkflow> {
    this.stage('prepare'); await setImmediate(); if (this.branch === 'After') await this.signal.cancel();
    return {workflow: workflow(), overviewDraft: {paperId: 'paper', attachmentIds: [], contextSnapshotId: 'snapshot', overviewProfileSelectionRevision: 1n,
      paperTemplateRef: null, modelSelection: null, imageAssets: [], sharedConversationId: nil, sharedRequestId: nil}};
  }
  async overview(draft: DoclingPaperOverviewDraft, _cancellation: CancellationSignal): Promise<string> {
    assert.equal(draft.contextSnapshotId, 'snapshot'); this.stage('overview');
    if (this.branch === 'CreateUnknown') throw AiCommandError.from(new AiError('RunCreationUnknown', {runId: nil, phase: 'test', safeCause: 'test', priorCode: null, sqliteCode: null, sqliteExtendedCode: null}));
    if (this.branch === 'TerminalUnknown') throw AiCommandError.from(new AiError('RunTerminalUnknown', {runId: 'run', phase: 'test', safeCause: 'test', priorCode: null, sqliteCode: null, sqliteExtendedCode: null}));
    if (this.branch === 'Failure') throw AiCommandError.from(new AiError('Provider', 'invalid_response')); return 'run';
  }
  async complete(id: string, run: string): Promise<PaperAnalysisWorkflow> {assert.equal(id, 'workflow'); assert.equal(run, 'run'); this.stage('complete'); return workflow();}
  async failure(id: string, code: string, _message: string): Promise<PaperAnalysisWorkflow> {
    assert.equal(id, 'workflow'); assert.equal(code, this.branch === 'After' ? 'canceled' : 'invalid_response'); this.stage('failure'); return workflow();
  }
}
test('cancellation_unknown_outcome_and_completion_keep_the_original_request_and_lease', async () => {
  for (const branch of ['Before', 'After', 'CreateUnknown', 'TerminalUnknown', 'Failure', 'Success'] as const) {
    const manager = new PaperAnalysisWorkflowManager(), lease = manager.registerForPaper('request', 'paper'), signal = lease.signal();
    if (branch === 'Before') await signal.cancel(); const host = new Host(branch, signal, manager.clone());
    const draft: PaperAnalysisStartDraft = {regenerate: false, clientRequestId: 'request', paperId: 'paper', attachmentIds: [], overviewProfileSelectionRevision: 1n,
      paperTemplateRef: null, modelSelection: null, imageAssets: [], skillSourceIds: [], resourceInputs: []};
    let result: {ok: true; value: PaperAnalysisWorkflow} | {ok: false; error: unknown};
    try {result = {ok: true, value: await startWorkflow(host, draft, signal)};} catch (error) {result = {ok: false, error};}
    const expected = branch === 'Before' ? [] : branch === 'After' ? ['sources', 'prepare', 'failure'] : branch === 'CreateUnknown' || branch === 'TerminalUnknown'
      ? ['sources', 'prepare', 'overview'] : branch === 'Failure' ? ['sources', 'prepare', 'overview', 'failure'] : ['sources', 'prepare', 'overview', 'complete'];
    assert.deepEqual(host.events, expected, branch);
    if (branch === 'Before' || branch === 'CreateUnknown' || branch === 'TerminalUnknown') {
      assert.ok(!result.ok && result.error instanceof AiCommandError);
      assert.equal(result.error.code(), branch === 'Before' ? 'canceled' : branch === 'CreateUnknown' ? 'data_operation_outcome_unknown' : 'ai_run_terminal_outcome_unknown');
    } else {assert.ok(result.ok); assert.equal(result.value.id, 'workflow');}
    assert.equal(manager.activeRequest('paper'), 'request'); lease[Symbol.dispose](); assert.equal(manager.activeRequest('paper'), null);
  }
});
