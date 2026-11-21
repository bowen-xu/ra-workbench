/** Complete original real changeset, two-turn application and undo helpers. */
import {randomUUID} from 'node:crypto';
import {readFile, mkdir, access} from 'node:fs/promises';
import {join, isAbsolute} from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {ConversationId} from '@research-assistant/agent-core/conversation';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {AppStore} from '../../../../src/storage/app-store.mts';
import {AgentSessionService} from '../../../../src/agent/service.mts';
import {AgentModelResolver} from '../../../../src/agent/model.mts';
import {AgentChatGptAuthentication} from '../../../../src/agent/authentication/index.mts';
import {WritingSubmissionService} from '../../../../src/agent/writing-submission.mts';
import {JsonCredentialStore} from '../../../../src/ai/credential.mts';
import {executionProfile} from '../../../../src/agent/execution-profile.mts';
import type {ApplicationScope} from '../../../../src/agent/repository/proposal-applications.mts';
import type {CodexAppServerManager} from '../../../../src/ai/codex-app-server.mts';
import {check, step, sha256Hex, seedWritingManuscript, writingSelection} from './agent-fixture.mts';
async function exists(path: string) {try {await access(path); return true;} catch {return false;}}
export async function runRealChangesetAgent(bridge: CodexAppServerManager, work: string, rejectStaleEditor: boolean, persistedFixture: string | null): Promise<void> {
  if (persistedFixture !== null) {check(isAbsolute(persistedFixture) && !await exists(join(persistedFixture, 'research-assistant.sqlite3')), 'Setup'); await step('Setup', mkdir(persistedFixture, {recursive: true}));}
  const db = await step('Setup', sqlite3.open(persistedFixture === null ? ':memory:' : join(persistedFixture, 'research-assistant.sqlite3'))); await step('Setup', migrate(db));
  const store = await AppStore.forTest(db, join(persistedFixture ?? work, 'objects')), service = await step('Setup', AgentSessionService.fromAppStore(store));
  const [conversationId, manuscriptId, sourceId, sourceHash] = await seedWritingManuscript(store);
  const models = AgentModelResolver.fromAppStore(store, JsonCredentialStore.fromPath(join(work, 'credentials.json'))).withChatgpt(new AgentChatGptAuthentication(bridge));
  const writing = WritingSubmissionService.fromAppStore(store).withModelResolver(models), path = join(store.manuscriptDirectory(), manuscriptId, 'source/main.tex'), original = await step('Setup', readFile(path));
  const editor = rejectStaleEditor ? {session_id: randomUUID(), revision: randomUUID()} : null, editorText = 'Unsaved editor baseline before the Agent turn.';
  const record = await step('Setup', writing.prepare(models, {resources: [], userInput: [], conversationId, requestId: randomUUID(),
    text: `Use the approved isolated writing workspace. First call research_exec_command exactly once with a shell command that replaces main.tex with a minimal valid LaTeX article containing the sentence \`Agent changeset revision.\`. Then call research_review_workspace_changes exactly once. Do not claim that the live manuscript was changed or that the proposal was published. Finally reply with only CHANGESET_READY. The manuscript source is ${sourceId}.`,
    context: {manuscriptId, files: [{relativePath: 'main.tex', expectedDiskSha256: sourceHash, buffer: editor === null ? null : {revision: editor.revision, text: editorText}, selection: null}]}, retrieval: null, sessionConfig: null, turnConfig: null, model: writingSelection}));
  const receipt = {conversation_id: conversationId, request_id: record.record.request_id, manuscript_id: manuscriptId}, snapshot = record.record.context_snapshot_id;
  const prepared = await step('Admission', writing.prepareWorkspace(receipt, snapshot, {manuscriptId, buffers: editor === null ? [] : [{path: 'main.tex', expectedDiskSha256: sourceHash, editor, text: editorText}]}));
  await step('Admission', writing.approveWorkspace(prepared)); const model = record.record.input.model, turnId = record.record.turn_id;
  const admission = await step('Admission', writing.startConfirmed(service, record, {receipt, contextSnapshotId: snapshot, model}, executionProfile(model, 'chatGptDefault')));
  check(admission.kind === 'Started', 'Admission'); check(await admission.owned.task.wait() === 'Completed', 'Task');
  const turn = (await step('Projection', service.open(ConversationId.fromUuid(conversationId)))).turn(turnId); check(turn?.outcome === 'completed', 'Projection'); const items = [...turn.items.values()];
  check(items.some(item => item.kind.type === 'toolCall' && item.kind.name === 'research_exec_command'), 'MissingShellCall');
  check(items.some(item => item.kind.type === 'toolCall' && item.kind.name === 'research_review_workspace_changes'), 'MissingWorkspaceReview');
  check(items.some(item => item.kind.type === 'assistantMessage' && item.text.includes('CHANGESET_READY')), 'MissingAnswer');
  check((await step('Setup', readFile(path))).equals(original), 'Application');
  const review = await step('WorkspaceReview', writing.reviewWorkspace(receipt, snapshot)); check(review.changes.some(change => change.path === 'main.tex'), 'WorkspaceReview');
  await step('Proposal', mkdir(store.contentDirectory(), {recursive: true})); const proposal = await step('Proposal', writing.publishWorkspaceChanges(review.binding, review.changes));
  if (persistedFixture !== null) {check((await step('Proposal', writing.reviewProposal(conversationId, manuscriptId, proposal))).status === 'pending', 'Proposal'); return;}
  const operation = randomUUID();
  if (editor !== null) {
    const changed = {...editor, revision: randomUUID()}; let failed = false;
    try {await writing.beginProposalApplication(conversationId, proposal, operation, {manuscriptId, buffers: [{path: 'main.tex', expectedDiskSha256: sourceHash, editor: changed, text: 'User edit made after the Agent proposal.'}]});} catch {failed = true;}
    check(failed && await step('Application', writing.findProposalApplication(conversationId, manuscriptId, proposal)) === null &&
      (await step('Application', writing.reviewProposal(conversationId, manuscriptId, proposal))).status === 'pending' && (await step('Setup', readFile(path))).equals(original), 'Application'); return;
  }
  await step('Application', writing.beginProposalApplication(conversationId, proposal, operation, {manuscriptId, buffers: []}));
  const scope = {conversation: conversationId, manuscript: manuscriptId, proposal, operation}; await step('Application', writing.applyDiskProposalFile(scope, 'main.tex'));
  const undoId = randomUUID(); await step('Undo', writing.prepareProposalUndo(scope, undoId, {manuscriptId, buffers: []})); await step('Undo', writing.startProposalUndo(scope, undoId, {manuscriptId, buffers: []}));
  await step('Undo', writing.applyDiskUndoFile(scope, undoId, 'main.tex')); check((await step('Setup', readFile(path))).equals(original), 'Undo');
}
export interface ChangesetTurnRequest {conversationId: string; manuscriptId: string; sourceId: string; sourceHash: string; text: string}
async function runChangesetTurn(writing: WritingSubmissionService, models: AgentModelResolver, service: AgentSessionService, request: ChangesetTurnRequest) {
  const requestId = randomUUID(), record = await step('Setup', writing.prepare(models, {resources: [], userInput: [], conversationId: request.conversationId, requestId,
    text: `${request.text} The manuscript source is ${request.sourceId}.`, context: {manuscriptId: request.manuscriptId, files: [{relativePath: 'main.tex', expectedDiskSha256: request.sourceHash, buffer: null, selection: null}]},
    retrieval: null, sessionConfig: null, turnConfig: null, model: writingSelection}));
  const receipt = {conversation_id: request.conversationId, request_id: requestId, manuscript_id: request.manuscriptId}, snapshot = record.record.context_snapshot_id;
  const prepared = await step('Admission', writing.prepareWorkspace(receipt, snapshot, {manuscriptId: request.manuscriptId, buffers: []})); await step('Admission', writing.approveWorkspace(prepared));
  const model = record.record.input.model, turnId = record.record.turn_id, admission = await step('Admission', writing.startConfirmed(service, record, {receipt, contextSnapshotId: snapshot, model}, executionProfile(model, 'chatGptDefault')));
  check(admission.kind === 'Started', 'Admission'); check(await admission.owned.task.wait() === 'Completed', 'Task');
  const turn = (await step('Projection', service.open(ConversationId.fromUuid(request.conversationId)))).turn(turnId); check(turn, 'Projection'); const items = [...turn.items.values()];
  check(turn.outcome === 'completed' && items.some(item => item.kind.type === 'toolCall' && item.kind.name === 'research_exec_command') &&
    items.some(item => item.kind.type === 'toolCall' && item.kind.name === 'research_review_workspace_changes') && items.some(item => item.kind.type === 'assistantMessage' && (item.text.includes('CHANGESET_ONE_READY') || item.text.includes('CHANGESET_TWO_READY'))), 'Projection');
  const review = await step('WorkspaceReview', writing.reviewWorkspace(receipt, snapshot)); check(review.changes.some(change => change.path === 'main.tex'), 'WorkspaceReview');
  const proposal = await step('Proposal', writing.publishWorkspaceChanges(review.binding, review.changes)); return [receipt, proposal] as const;
}
async function applyChangeset(writing: WritingSubmissionService, conversation: string, manuscript: string, proposal: string): Promise<ApplicationScope> {
  const scope = {conversation, manuscript, proposal, operation: randomUUID()}; await step('Application', writing.beginProposalApplication(conversation, proposal, scope.operation, {manuscriptId: manuscript, buffers: []}));
  await step('Application', writing.applyDiskProposalFile(scope, 'main.tex')); return scope;
}
async function undoChangeset(writing: WritingSubmissionService, scope: ApplicationScope): Promise<void> {
  const undo = randomUUID(); await step('Undo', writing.prepareProposalUndo(scope, undo, {manuscriptId: scope.manuscript, buffers: []}));
  await step('Undo', writing.startProposalUndo(scope, undo, {manuscriptId: scope.manuscript, buffers: []})); await step('Undo', writing.applyDiskUndoFile(scope, undo, 'main.tex'));
}
export async function runRealMultiStepChangesets(bridge: CodexAppServerManager, work: string): Promise<void> {
  const db = await step('Setup', sqlite3.open(':memory:')); await step('Setup', migrate(db)); const store = await AppStore.forTest(db, join(work, 'objects')), service = await step('Setup', AgentSessionService.fromAppStore(store));
  const [conversationId, manuscriptId, sourceId, initialHash] = await seedWritingManuscript(store), models = AgentModelResolver.fromAppStore(store, JsonCredentialStore.fromPath(join(work, 'credentials.json'))).withChatgpt(new AgentChatGptAuthentication(bridge));
  const writing = WritingSubmissionService.fromAppStore(store).withModelResolver(models), path = join(store.manuscriptDirectory(), manuscriptId, 'source/main.tex'), original = await step('Setup', readFile(path)); await step('Setup', mkdir(store.contentDirectory(), {recursive: true}));
  const first = await runChangesetTurn(writing, models, service, {conversationId, manuscriptId, sourceId, sourceHash: initialHash, text: 'Replace main.tex with a minimal valid LaTeX article containing exactly the sentence `Agent multi-step revision one.`. Call research_exec_command exactly once, then research_review_workspace_changes exactly once, and finally reply only CHANGESET_ONE_READY.'});
  const firstScope = await applyChangeset(writing, conversationId, manuscriptId, first[1]), afterFirst = await step('Setup', readFile(path)); check(afterFirst.toString().includes('Agent multi-step revision one.'), 'Application');
  const second = await runChangesetTurn(writing, models, service, {conversationId, manuscriptId, sourceId, sourceHash: sha256Hex(afterFirst), text: 'Update the current main.tex article so it retains `Agent multi-step revision one.` and adds `Agent multi-step revision two.`. Call research_exec_command exactly once, then research_review_workspace_changes exactly once, and finally reply only CHANGESET_TWO_READY.'});
  const secondScope = await applyChangeset(writing, conversationId, manuscriptId, second[1]), finalBytes = await step('Setup', readFile(path)); check(finalBytes.toString().includes('Agent multi-step revision one.') && finalBytes.toString().includes('Agent multi-step revision two.'), 'Application');
  await undoChangeset(writing, secondScope); await undoChangeset(writing, firstScope); check((await step('Setup', readFile(path))).equals(original), 'Undo');
}
