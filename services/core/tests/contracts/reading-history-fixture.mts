import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import type {TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {AgentEvent, encodeAgentEvent, type EventPayload} from '@research-assistant/agent-core/protocol';
import {ConversationId} from '@research-assistant/agent-core/conversation';
import type {ReadingSessionRowV1} from '@research-assistant/workbench-backend-sdk/paper-context-prepare';
import type {PreparationResources} from '../../src/runtime-plugins/literature-context/preparation.mts';
import {HistoryResources} from '../../src/runtime-plugins/literature-analysis/resources.mts';
import {ReadingHistoryResources} from '../../src/runtime-plugins/literature-reading-history/resources.mts';

export const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
export const origin = {packageKey: 'fixture-package', instanceId: id(90), nativeRequestId: id(91)};
export const revision = 9007199254740993n;

export async function fixture(t: TestContext) {
  const db = await sqlite3.open(':memory:'); db.configure('integerMode', 'bigint'); t.after(() => db.close());
  // Minimal synthetic tables for the original fixed resource SQL; no product migration is modified.
  await db.exec(`
    create table paper_analysis_workflows(id,paper_id,context_snapshot_id,status,provider_id,model_id,reasoning_effort,prompt_set_version,active_turn_kind,revision,supersedes_workflow_id,created_at,updated_at,completed_at);
    create table agent_paper_analysis_bindings(workflow_id,conversation_id);
    create table paper_analysis_turns(id,workflow_id,ordinal,turn_kind,status,candidate_id,created_at,finished_at);
    create table paper_analysis_turn_attempts(id,turn_id,attempt,status,normalized_messages_json,provider_id,model_id,reasoning_effort,ai_run_id,candidate_id,input_hash,output_hash,input_tokens,output_tokens,error_code,error_message,created_at,started_at,finished_at);
    create table ai_candidate_recovery_audits(candidate_id,recovery_reason,recovery_version,recovered_at);
    create table agent_paper_analysis_submissions(attempt_id,conversation_id,request_id,turn_id,ai_run_id,candidate_id,terminal_status);
    create table agent_items(conversation_id,ordinal,payload_json);
    create table paper_ai_reading_sessions(id,paper_id,status,updated_at);
    create table paper_ai_reading_turns(id,session_id,ordinal,user_message,assistant_message,messages_json,provider_id,model_id,reasoning_effort,context_window_tokens,context_window_source,status,input_hash,output_hash,input_tokens,output_tokens,error_code,error_message,concept_retrieval_enabled,concept_retrieval_trace_id,created_at,finished_at,raw_request_json,raw_response_json);
    create table paper_context_attachments(snapshot_id,attachment_id,content_sha256,parse_run_id,ordinal);
  `);
  const sql = (name: string) => readFile(new URL(`../../../../tests/fixtures/native-resources-v1/literature/${name}.v1.sql`, import.meta.url), 'utf8');
  const history: HistoryResources = Reflect.construct(HistoryResources, await Promise.all(['workflow', 'latest', 'turns', 'attempts'].map(name => sql('analysis-history-' + name))));
  const summaries = new Map<string, ReadingSessionRowV1>();
  const preparation: Pick<PreparationResources, 'captureSessionSummary'> = {async captureSessionSummary(_db, session) {return summaries.get(session) ?? null;}};
  const resources: ReadingHistoryResources = Reflect.construct(ReadingHistoryResources, [preparation, history,
    ...await Promise.all(['session-list', 'session-archive', 'session-turns', 'turn-debug', 'bootstrap-attachments'].map(name => sql('reading-history-' + name)))]);
  await db.run("insert into paper_analysis_workflows(id,paper_id,context_snapshot_id,status,provider_id,model_id,prompt_set_version,revision,created_at,updated_at) values('workflow','paper','snapshot','overview_ready','provider','model','v1',?1,'created','updated')", [revision]);
  await db.run("insert into paper_analysis_turns(id,workflow_id,ordinal,turn_kind,status,created_at) values('turn','workflow',0,'paper_overview','interrupted','created')");
  await db.run("insert into paper_context_attachments values('snapshot','attachment','hash','parse',0)");
  const summary: ReadingSessionRowV1 = {id: 'session', paperId: 'paper', contextSnapshotId: 'snapshot', attachmentIdsJson: '["attachment"]', parseRunIdsJson: '["parse"]', providerId: 'provider', modelId: 'model', reasoningEffort: null, bootstrapKind: 'default', sourceWorkflowId: null, sourceWorkflowRevision: revision, bootstrapHash: null, conceptRetrievalDefault: false, title: 'Synthetic', status: 'active', createdAt: 'created', updatedAt: 'updated'};
  summaries.set('session', summary);
  await db.run("insert into paper_ai_reading_sessions values('session','paper','active','updated')");
  const conversation = ConversationId.fromUuid(id(1)); let sequence = 0n;
  async function append(payload: EventPayload) {
    sequence++; const event = AgentEvent.new(conversation, sequence, sequence, id(2), payload);
    await db.run('insert into agent_items values(?1,?2,?3)', [conversation, sequence, Buffer.from(encodeAgentEvent(event)).toString()]);
  }
  async function attempt(number: number, outcome: 'completed' | 'failed' | 'canceled' | 'interrupted') {
    const turn = id(10 + number);
    await append({type: 'turnStarted', taskKind: 'regular', turnId: turn, contextSnapshotId: id(3), model: {providerId: 'fixture', modelId: 'fixture', revision: null}});
    await append({type: 'turnFinished', turnId: turn, outcome});
    await db.run("insert into paper_analysis_turn_attempts(id,turn_id,attempt,status,normalized_messages_json,provider_id,model_id,created_at) values(?1,'turn',?2,'interrupted',?3,'provider','model','created')", [id(40 + number), BigInt(number), '[{"kind":"task_prompt","content":"Historical Ω"}]']);
    await db.run('insert into agent_paper_analysis_submissions(attempt_id,conversation_id,request_id,turn_id) values(?1,?2,?3,?4)', [id(40 + number), conversation, id(2), turn]);
  }
  assert.equal(db.inTransaction, false);
  return {db, resources, summaries, summary, attempt};
}
