/** All18 original ignored agent_execution_smoke.rs entry bodies and timeouts. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {CodexAppServerManager} from '../../../../src/ai/codex-app-server.mts';
import {PROFILE_OWNER, developmentBridge, timeout} from './fixture.mts';
import {runSharedAgent} from './writing-source.mts';
import {runRealChangesetAgent, runRealMultiStepChangesets} from './changesets.mts';
import {runRealNoteChildAgent, runRealNoteRewriteAgent, runRealReadingNoteChildAgent, runRealReadingNoteAgent} from './notes.mts';
import {runRealPaperReadingAgent, runRealStructuredPaperOverview} from './paper.mts';
import {runRealCompileAgent} from './compile.mts';
const modelTools = 'real model/tool calls; requires explicit opt-in, app-owned login, and closed development application';
const modelOnly = 'real model call; requires explicit opt-in, app-owned login, and closed development application';
const modelFixture = 'real model/tool calls; requires explicit opt-in, app-owned login, a fixture directory, and closed development application';
async function runSmoke(seconds: number, run: (bridge: CodexAppServerManager, work: string, fixture: string | null) => Promise<void>, fixtureVariable?: string): Promise<void> {
  const owner = await PROFILE_OWNER.acquire(); try {
    const fixture = fixtureVariable === undefined ? null : process.env[fixtureVariable]; if (fixtureVariable !== undefined) assert.ok(fixture, 'native fixture directory is required');
    await using f = await developmentBridge(); try {await timeout(seconds * 1000, run(f.bridge, f.work, fixture ?? null));} finally {await f.bridge.stop();}
  } finally {owner.release();}
}
test('authenticated_chatgpt_agent_execution_reads_frozen_source', {skip: modelTools}, () => runSmoke(180, (bridge, work) => runSharedAgent(bridge, work, false, false, false, false)));
test('authenticated_chatgpt_agent_execution_spawns_writing_child', {skip: modelTools}, () => runSmoke(150, (bridge, work) => runSharedAgent(bridge, work, true, false, false, false)));
test('authenticated_chatgpt_agent_execution_reads_dirty_editor_buffer', {skip: modelTools}, () => runSmoke(180, (bridge, work) => runSharedAgent(bridge, work, false, true, false, false)));
test('authenticated_chatgpt_agent_execution_reads_selected_editor_range', {skip: modelTools}, () => runSmoke(180, (bridge, work) => runSharedAgent(bridge, work, false, false, true, false)));
test('authenticated_chatgpt_agent_execution_reopens_writing_conversation', {skip: modelTools}, () => runSmoke(240, (bridge, work) => runSharedAgent(bridge, work, false, false, false, true)));
test('authenticated_chatgpt_agent_execution_creates_and_undoes_writing_changeset', {skip: modelTools}, () => runSmoke(180, (bridge, work) => runRealChangesetAgent(bridge, work, false, null)));
test('authenticated_chatgpt_agent_execution_rejects_stale_editor_changeset', {skip: modelTools}, () => runSmoke(180, (bridge, work) => runRealChangesetAgent(bridge, work, true, null)));
test('authenticated_chatgpt_agent_execution_persists_pending_writing_review', {skip: modelFixture}, () => runSmoke(180, (bridge, work, fixture) => {assert.ok(fixture); return runRealChangesetAgent(bridge, work, false, fixture);}, 'RESEARCH_AGENT_NATIVE_WRITING_REVIEW_FIXTURE_DIRECTORY'));
test('authenticated_chatgpt_agent_execution_applies_two_writing_changesets', {skip: modelTools}, () => runSmoke(300, runRealMultiStepChangesets));
test('authenticated_chatgpt_agent_execution_reads_frozen_paper_source', {skip: modelTools}, () => runSmoke(180, (bridge, work) => runRealPaperReadingAgent(bridge, work, false, true, true, false)));
test('authenticated_chatgpt_agent_execution_reads_paper_image', {skip: 'real vision model/tool call; requires explicit opt-in, app-owned login, and closed development application'}, () => runSmoke(180, (bridge, work) => runRealPaperReadingAgent(bridge, work, true, true, true, false)));
test('authenticated_chatgpt_agent_execution_spawns_paper_child', {skip: modelTools}, () => runSmoke(180, (bridge, work) => runRealPaperReadingAgent(bridge, work, false, false, false, true)));
test('authenticated_chatgpt_agent_execution_spawns_note_child', {skip: modelOnly}, () => runSmoke(180, runRealNoteChildAgent));
test('authenticated_chatgpt_persists_pending_note_rewrite_review', {skip: modelFixture}, () => runSmoke(180, (bridge, work, fixture) => {assert.ok(fixture); return runRealNoteRewriteAgent(bridge, work, fixture);}, 'RESEARCH_AGENT_NATIVE_NOTE_REVIEW_FIXTURE_DIRECTORY'));
test('authenticated_chatgpt_agent_execution_spawns_reading_note_child', {skip: modelOnly}, () => runSmoke(180, runRealReadingNoteChildAgent));
test('authenticated_chatgpt_persists_scoped_reading_note_conversation', {skip: 'real model call; requires explicit opt-in, app-owned login, a fixture directory, and closed development application'}, () => runSmoke(180, (bridge, work, fixture) => {assert.ok(fixture); return runRealReadingNoteAgent(bridge, work, fixture);}, 'RESEARCH_AGENT_NATIVE_READING_NOTE_FIXTURE_DIRECTORY'));
test('authenticated_chatgpt_persists_structured_paper_overview_candidate', {skip: 'real structured model call; requires explicit opt-in, app-owned login, and closed development application'}, () => runSmoke(180, runRealStructuredPaperOverview));
test('authenticated_chatgpt_agent_execution_compiles_approved_copy', {skip: modelTools}, () => runSmoke(180, runRealCompileAgent));
