import type {TestContext} from 'node:test';
import {InputQueue} from '@research-assistant/agent-core/input-queue';
import {SubmissionInputSerde, type SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {QueuedCompactionState} from '../../src/agent/repository/input-queue/queued-compaction.mts';
import {Snapshot} from '../../src/agent/repository/input-queue.mts';
import {fixture, conversation, workspaceResource, input, cancel} from './queue-mutation-errors-fixture.mts';
export {fixture, rejected, conversation, workspaceResource, input, operation, prepare} from './queue-mutation-errors-fixture.mts';

export const command = {...cancel, expectedQueueRevision: 2n};
export function record(): SubmissionRecord {
  return {conversation_id: conversation, request_id: command.previewRequestId,
    turn_id: '10000000-0000-4000-8000-000000000011', context_snapshot_id: '10000000-0000-4000-8000-000000000012',
    input: {text: 'frozen', userInput: [], skillInstructions: [], model: {providerId: 'fixture', modelId: 'test', revision: null}, reasoningEffort: null,
      serviceTier: null, remoteCompactionV2: null, context: [{sourceId: 'manuscript:fixture', kind: 'manuscript', resourceId: workspaceResource,
        revision: '1', anchor: JSON.stringify({manuscriptId: workspaceResource}), text: 'synthetic context'}], instructions: [], instructionConfigs: [], skills: []}};
}
export function state(): QueuedCompactionState {
  return {record: record(), queue: InputQueue.new(conversation), claimRevision: 0n, expectedRevision: 0n, outcome: null, current: false, retirement: null};
}
/** Actual original SQL owners over synthetic rows; no app startup or model execution. */
export async function writingFixture(t: TestContext) {
  const f = await fixture(t);
  await f.sql.exec(`CREATE TABLE agent_submissions(conversation_id TEXT,request_id TEXT,turn_id TEXT,context_snapshot_id TEXT,schema_version INTEGER,input_json TEXT);
CREATE TABLE agent_compaction_preparations(conversation_id TEXT,request_id TEXT,expected_revision INTEGER);
CREATE TABLE agent_input_queues(conversation_id TEXT,revision INTEGER,snapshot_json TEXT);
CREATE TABLE agent_input_queue_previews(input_id TEXT,conversation_id TEXT,request_id TEXT);
CREATE TABLE agent_input_queue_admissions(input_id TEXT);`);
  const saved = record(), encoded = Buffer.from(SubmissionInputSerde.encode(saved.input)).toString('utf8');
  await f.sql.run('INSERT INTO agent_submissions VALUES(?,?,?,?,1,?)', [conversation, saved.request_id, saved.turn_id, saved.context_snapshot_id, encoded]);
  const queue = InputQueue.new(conversation).apply(0n, {kind: 'add', input: {id: input, text: saved.input.text, userInput: [], origin: null}}).apply(1n, {kind: 'prepare', id: input});
  await f.sql.run('INSERT INTO agent_input_queues VALUES(?,?,?)', [conversation, queue.revision(), Snapshot.encode(queue)]);
  await f.sql.run('INSERT INTO agent_input_queue_previews VALUES(?,?,?)', [input, conversation, saved.request_id]);
  return f;
}
