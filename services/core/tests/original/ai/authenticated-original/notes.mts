/** Four complete original note/reading-note acceptance helpers; real owners only. */
import {randomUUID} from 'node:crypto';
import {mkdir, access} from 'node:fs/promises';
import {isAbsolute, join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import sqlite3 from '@appthreat/sqlite3';
import {ConversationId} from '@research-assistant/agent-core/conversation';
import {ModelError} from '@research-assistant/agent-core/model';
import {RunError} from '@research-assistant/agent-core/runner';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {AppStore} from '../../../../src/storage/app-store.mts';
import {AgentSessionService} from '../../../../src/agent/service.mts';
import {AgentModelResolver} from '../../../../src/agent/model.mts';
import {AgentChatGptAuthentication} from '../../../../src/agent/authentication/index.mts';
import {JsonCredentialStore} from '../../../../src/ai/credential.mts';
import {createConversation, SqliteConversationCatalog} from '../../../../src/agent/repository.mts';
import * as noteSubmission from '../../../../src/agent/note-submission.mts';
import * as noteStart from '../../../../src/agent/note-start.mts';
import * as readingSubmission from '../../../../src/agent/reading-note-submission.mts';
import * as readingStart from '../../../../src/agent/reading-note-start.mts';
import * as childCommands from '../../../../src/agent/note-child-commands.mts';
import * as noteReview from '../../../../src/agent/note-review.mts';
import * as noteApplication from '../../../../src/agent/note-application.mts';
import {materialize} from '../../../../src/notes/agent-context.mts';
import {insertReadingFixture} from '../../notes/context-fixture.mts';
import {rowValues} from '../repository-original/fixture.mts';
import {json, object} from '../provider-original/fixture.mts';
import type {CodexAppServerManager} from '../../../../src/ai/codex-app-server.mts';
import {check, step, selection} from './agent-fixture.mts';
async function absent(path: string) {try {await access(path); return false;} catch {return true;}}
async function activeParent(_turnId: string, signal: {cancelled(): Promise<void>}): Promise<void> {
  const timeout = new AbortController(); try {await Promise.race([signal.cancelled().then(() => {throw new RunError('Model', new ModelError('Canceled'));}), sleep(30000, undefined, {signal: timeout.signal})]);} finally {timeout.abort();}
}
export async function runRealNoteChildAgent(bridge: CodexAppServerManager, work: string): Promise<void> {
  const db = await step('Setup', sqlite3.open(':memory:')); await step('Setup', migrate(db)); const conversationId = randomUUID(), pageId = randomUUID();
  await step('Setup', createConversation(db, ConversationId.fromUuid(conversationId), 'Note child smoke'));
  await step('Setup', db.run("insert into note_pages(id,title,created_at,updated_at) values(?1,'Synthetic note','now','now')", [pageId]));
  await step('Setup', db.run("insert into note_blocks(id,page_id,scope_kind,block_type,content_json,created_at,updated_at) values('note-child-block',?1,'page','paragraph',?2,'now','now')", [pageId, json({kind: 'inline', items: [{type: 'text', text: 'Frozen note child evidence', styles: []}]})]));
  await step('Setup', db.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'note',?2)", [conversationId, pageId]));
  const store = await AppStore.forTest(db, join(work, 'note-child-objects')), models = AgentModelResolver.fromAppStore(store, JsonCredentialStore.fromPath(join(work, 'note-child-credentials.json'))).withChatgpt(new AgentChatGptAuthentication(bridge));
  const service = await step('Setup', AgentSessionService.fromAppStore(store)), parent = await step('Setup', noteSubmission.prepare(store, models, {userInput: [], conversationId, requestId: randomUUID(), text: 'This parent submission only provides the frozen note scope.',
    context: {pageId, expectedRevision: 0n, blockId: null}, retrieval: null, model: selection, sessionConfig: null, turnConfig: null}));
  const owner = await step('Admission', Promise.resolve().then(() => service.startOwnedTurn(ConversationId.fromUuid(conversationId), activeParent)));
  const child = await step('Admission', childCommands.spawnNoteChild(store, new SqliteConversationCatalog(store.sharedAgentConnection()), models, service,
    {parentConversationId: conversationId, parentTurnId: parent.turn_id, pageId, prompt: 'Reply with only NOTE_CHILD_OK.', approvedServers: new Set()}));
  let turn: Awaited<ReturnType<typeof service.open>> extends {turn(id: string): infer T} ? T : never;
  for (let i = 0; i < 120; i++) {const value = (await step('Projection', service.open(ConversationId.fromUuid(child.childConversationId)))).turn(child.turnId); if (value && value.outcome !== null) {turn = value; break;} await sleep(500);}
  check(turn, 'ChildTurnTimeout'); check(turn.outcome === 'completed', 'ChildOutcome'); check([...turn.items.values()].some(item => item.kind.type === 'assistantMessage' && item.text.includes('NOTE_CHILD_OK')), 'ChildAnswerMissing');
  await step('Task', Promise.resolve().then(() => service.tasks().cancel(ConversationId.fromUuid(conversationId), owner.task.runId()))); await owner.task.wait();
}
export async function runRealReadingNoteChildAgent(bridge: CodexAppServerManager, work: string): Promise<void> {
  const db = await step('Setup', sqlite3.open(':memory:')); await step('Setup', migrate(db)); const conversationId = randomUUID(), readingNoteId = randomUUID();
  await step('Setup', createConversation(db, ConversationId.fromUuid(conversationId), 'Reading-note child smoke')); await insertReadingFixture(db, readingNoteId, 'Frozen reading-note evidence');
  await step('Setup', db.run("update reading_note_sources set paper_title_snapshot='Synthetic paper',page_index=0,quote_exact='Frozen reading quote' where block_id=?1", [readingNoteId]));
  await step('Setup', db.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'readingNote',?2)", [conversationId, readingNoteId]));
  const store = await AppStore.forTest(db, join(work, 'reading-note-child-objects')), models = AgentModelResolver.fromAppStore(store, JsonCredentialStore.fromPath(join(work, 'reading-note-child-credentials.json'))).withChatgpt(new AgentChatGptAuthentication(bridge));
  const service = await step('Setup', AgentSessionService.fromAppStore(store)), parent = await step('Setup', readingSubmission.prepare(store, models, {userInput: [], conversationId, requestId: randomUUID(), text: 'This parent submission only provides the frozen reading-note scope.',
    context: {readingNoteId, expectedRevision: 0n}, retrieval: null, model: selection, sessionConfig: null, turnConfig: null}));
  const owner = await step('Admission', Promise.resolve().then(() => service.startOwnedTurn(ConversationId.fromUuid(conversationId), activeParent)));
  const child = await step('Admission', childCommands.spawnReadingNoteChild(store, new SqliteConversationCatalog(store.sharedAgentConnection()), models, service,
    {parentConversationId: conversationId, parentTurnId: parent.turn_id, readingNoteId, prompt: 'Reply with only READING_NOTE_CHILD_OK.', approvedServers: new Set()}));
  let turn: Awaited<ReturnType<typeof service.open>> extends {turn(id: string): infer T} ? T : never;
  for (let i = 0; i < 120; i++) {const value = (await step('Projection', service.open(ConversationId.fromUuid(child.childConversationId)))).turn(child.turnId); if (value && value.outcome !== null) {turn = value; break;} await sleep(500);}
  check(turn, 'ChildTurnTimeout'); check(turn.outcome === 'completed', 'ChildOutcome'); check([...turn.items.values()].some(item => item.kind.type === 'assistantMessage' && item.text.includes('READING_NOTE_CHILD_OK')), 'ChildAnswerMissing');
  await step('Task', Promise.resolve().then(() => service.tasks().cancel(ConversationId.fromUuid(conversationId), owner.task.runId()))); await owner.task.wait();
}
export async function runRealNoteRewriteAgent(bridge: CodexAppServerManager, work: string, fixture: string): Promise<void> {
  check(isAbsolute(fixture) && await absent(join(fixture, 'research-assistant.sqlite3')), 'Setup'); await step('Setup', mkdir(fixture, {recursive: true}));
  const db = await step('Setup', sqlite3.open(join(fixture, 'research-assistant.sqlite3'))); await step('Setup', migrate(db)); const conversationId = randomUUID(), pageId = randomUUID(), otherPageId = randomUUID();
  await step('Setup', createConversation(db, ConversationId.fromUuid(conversationId), 'Native note rewrite review'));
  for (const [id, title] of [[pageId, 'Agent rewrite fixture'], [otherPageId, 'Unrelated note fixture']]) await step('Setup', db.run("insert into note_pages(id,title,created_at,updated_at)\n             values(?1,?2,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))", [id, title]));
  const selected = json({kind: 'inline', items: [{type: 'text', text: 'The experiment has a clear result.', styles: []}]}), unrelated = json({kind: 'inline', items: [{type: 'text', text: 'This unrelated note must remain unchanged.', styles: []}]});
  await step('Setup', db.run("insert into note_blocks(id,page_id,scope_kind,block_type,position,content_json,created_at,updated_at)\n         values('rewrite-target',?1,'page','paragraph',0,?2,\n                strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))", [pageId, selected]));
  await step('Setup', db.run("insert into note_blocks(id,page_id,scope_kind,block_type,position,content_json,created_at,updated_at)\n         values('unrelated-target',?1,'page','paragraph',0,?2,\n                strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))", [otherPageId, unrelated]));
  await step('Setup', db.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'note',?2)", [conversationId, pageId]));
  const store = await AppStore.forTest(db, join(fixture, 'objects')), models = AgentModelResolver.fromAppStore(store, JsonCredentialStore.fromPath(join(work, 'note-rewrite-credentials.json'))).withChatgpt(new AgentChatGptAuthentication(bridge));
  const context = {pageId, expectedRevision: 0n, blockId: 'rewrite-target'}, source = await step('Setup', materialize(store, context));
  const record = await step('Setup', noteSubmission.prepare(store, models, {userInput: [], conversationId, requestId: randomUUID(),
    text: `Call research_propose_note_rewrite exactly once for sourceId \`${source.sourceId}\` and blockId \`rewrite-target\`. Replace the block with one plain unstyled text item whose complete text is \`The experiment produced a clear result.\`. Do not call any other tool, do not claim the note was saved, and finally reply with only NOTE_REWRITE_READY.`,
    context, retrieval: null, model: selection, sessionConfig: null, turnConfig: null}));
  const service = await step('Setup', AgentSessionService.fromAppStore(store)), admission = await step('Admission', noteStart.start(store, models, service, {conversationId, requestId: record.request_id, pageId, contextSnapshotId: record.context_snapshot_id, model: record.input.model, mode: 'chatGptDefault'}));
  check(admission.kind === 'Started', 'Admission'); check(await admission.owned.task.wait() === 'Completed', 'Task'); const turn = (await step('Projection', service.open(ConversationId.fromUuid(conversationId)))).turn(record.turn_id);
  check(turn && turn.outcome === 'completed' && [...turn.items.values()].some(item => item.kind.type === 'assistantMessage' && item.text.includes('NOTE_REWRITE_READY')), 'Projection');
  const resultId = turn.itemOrder.find(id => {const item = turn.items.get(id); return item?.kind.type === 'toolResult' && item.kind.isError === false && item.text.includes('"kind":"noteInlineRewrite"');}); check(resultId, 'MissingToolResult');
  const scope = {conversationId, pageId, turnId: record.turn_id, itemId: resultId}, review = await step('NoteReview', noteReview.review(store, scope));
  const edits = object(review.proposal).edits; check(Array.isArray(edits), 'NoteReview'); const after = object(object(edits[0]).after), items = after.items; check(Array.isArray(items), 'NoteReview');
  check(review.baselineMatches && review.currentRevision === 0n && object(items[0]).text === 'The experiment produced a clear result.', 'NoteReview');
  const foreign = {...scope, pageId: otherPageId}; let readError: unknown, applyError: unknown;
  try {await noteReview.review(store, foreign);} catch (error) {readError = error;} try {await noteApplication.accept(store, {scope: foreign, requestId: randomUUID(), expectedRevision: 0n});} catch (error) {applyError = error;}
  check(readError instanceof noteReview.Error && readError.kind === 'Unbound' && applyError instanceof noteReview.Error && applyError.kind === 'Unbound', 'ScopeIsolation');
  await using guard = await store.connection(); check((await step('Setup', rowValues(guard.raw, 'select\n             (select revision from note_pages where id=?1),\n             (select revision from note_pages where id=?2),\n             (select count(*) from agent_note_applications)', [pageId, otherPageId]))).every(value => value === 0n), 'ScopeIsolation');
}
export async function runRealReadingNoteAgent(bridge: CodexAppServerManager, work: string, fixture: string): Promise<void> {
  check(isAbsolute(fixture) && await absent(join(fixture, 'research-assistant.sqlite3')), 'Setup'); await step('Setup', mkdir(fixture, {recursive: true}));
  const db = await step('Setup', sqlite3.open(join(fixture, 'research-assistant.sqlite3'))); await step('Setup', migrate(db)); const conversationId = randomUUID(), readingNoteId = randomUUID();
  await step('Setup', createConversation(db, ConversationId.fromUuid(conversationId), 'Native reading-note scope'));
  await step('Setup', db.run("insert into note_pages(id,title,created_at,updated_at)\n         values(?1,'Same-ID page fixture',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))", [readingNoteId]));
  await step('Setup', db.run("insert into note_blocks(id,page_id,scope_kind,block_type,position,content_json,created_at,updated_at)\n         values('same-id-page-block',?1,'page','paragraph',0,?2,\n                strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))", [readingNoteId, json({kind: 'inline', items: [{type: 'text', text: 'Independent page content.', styles: []}]})]));
  await insertReadingFixture(db, readingNoteId, 'Observed response latency decreased.'); await step('Setup', db.run("update reading_note_sources set paper_title_snapshot='Scoped Reading Paper',page_index=1,page_label='2',quote_exact='Latency decreased after the intervention.' where block_id=?1", [readingNoteId]));
  await step('Setup', db.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id)\n         values(?1,'readingNote',?2)", [conversationId, readingNoteId]));
  const store = await AppStore.forTest(db, join(fixture, 'objects')), models = AgentModelResolver.fromAppStore(store, JsonCredentialStore.fromPath(join(work, 'reading-note-scope-credentials.json'))).withChatgpt(new AgentChatGptAuthentication(bridge));
  const record = await step('Setup', readingSubmission.prepare(store, models, {userInput: [], conversationId, requestId: randomUUID(), text: 'Read the frozen reading-note body and quote. If both concern decreased latency, reply with only READING_NOTE_SCOPE_OK. Do not call any tool and do not claim to edit anything.', context: {readingNoteId, expectedRevision: 0n}, retrieval: null, model: selection, sessionConfig: null, turnConfig: null}));
  const service = await step('Setup', AgentSessionService.fromAppStore(store)), admission = await step('Admission', readingStart.start(store, models, service, {conversationId, requestId: record.request_id, readingNoteId, contextSnapshotId: record.context_snapshot_id, model: record.input.model, mode: 'chatGptDefault'}));
  check(admission.kind === 'Started', 'Admission'); check(await admission.owned.task.wait() === 'Completed', 'Task'); const turn = (await step('Projection', service.open(ConversationId.fromUuid(conversationId)))).turn(record.turn_id); check(turn, 'Projection');
  const items = [...turn.items.values()]; check(turn.outcome === 'completed' && items.some(item => item.kind.type === 'assistantMessage' && item.text.includes('READING_NOTE_SCOPE_OK')) && !items.some(item => item.kind.type === 'toolCall' || item.kind.type === 'toolResult'), 'Projection');
  let error: unknown; try {await noteSubmission.restore(store, {conversationId, requestId: record.request_id, pageId: readingNoteId});} catch (cause) {error = cause;}
  check(error instanceof noteSubmission.Error && error.kind === 'Unbound', 'ScopeIsolation');
  await using guard = await store.connection(); check((await step('Setup', rowValues(guard.raw, 'select\n             (select revision from note_pages where id=?1),\n             (select p.revision from note_pages p join reading_note_sources s on s.page_id=p.id where s.block_id=?1),\n             (select count(*) from agent_note_applications)', [readingNoteId]))).every(value => value === 0n), 'ScopeIsolation');
}
