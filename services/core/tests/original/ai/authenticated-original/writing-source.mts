/** Full original run_shared_agent with real frozen-source/child/journal owners. */
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import sqlite3 from '@appthreat/sqlite3';
import {ConversationId} from '@research-assistant/agent-core/conversation';
import {normalizeUuid} from '@research-assistant/agent-core/conversation';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {AppStore} from '../../../../src/storage/app-store.mts';
import {AgentSessionService} from '../../../../src/agent/service.mts';
import {JsonCredentialStore} from '../../../../src/ai/credential.mts';
import {AgentModelResolver} from '../../../../src/agent/model.mts';
import {AgentChatGptAuthentication} from '../../../../src/agent/authentication/index.mts';
import {WritingSubmissionService} from '../../../../src/agent/writing-submission.mts';
import {executionProfile} from '../../../../src/agent/execution-profile.mts';
import type {CodexAppServerManager} from '../../../../src/ai/codex-app-server.mts';
import {check, step, sha256Hex, seedWritingManuscript, writingSelection, AcceptanceError} from './agent-fixture.mts';
import {object} from '../provider-original/fixture.mts';
export async function runSharedAgent(bridge: CodexAppServerManager, work: string, includeChild: boolean, dirtyBuffer: boolean, selectedContext: boolean, reopenBetweenTurns: boolean): Promise<void> {
  const databasePath = join(work, 'writing-agent.sqlite'), objectsPath = join(work, 'objects'), db = await step('Setup', sqlite3.open(databasePath)); await step('Setup', migrate(db));
  let store = await AppStore.forTest(db, objectsPath), service = await step('Setup', AgentSessionService.fromAppStore(store));
  const [conversation, manuscript, sourceId, sourceHash, verificationCode] = await seedWritingManuscript(store), includeBuffer = dirtyBuffer || selectedContext,
    bufferRevision = includeBuffer ? randomUUID() : null, expectedCode = includeBuffer ? `dirty-${randomUUID().replaceAll('-', '')}` : verificationCode;
  const bufferText = includeBuffer ? selectedContext ? `prefix\nverification code: ${expectedCode}\nsuffix` : `Unsaved editor buffer\nverification code: ${expectedCode}` : null;
  const sourceSelection = selectedContext ? {startUtf16: BigInt('prefix\nverification code: '.length), endUtf16: BigInt('prefix\nverification code: '.length + expectedCode.length)} : null;
  let models = AgentModelResolver.fromAppStore(store, JsonCredentialStore.fromPath(join(work, 'credentials.json'))).withChatgpt(new AgentChatGptAuthentication(bridge));
  let writing = WritingSubmissionService.fromAppStore(store).withModelResolver(models);
  const context = {manuscriptId: manuscript, files: [{relativePath: 'main.tex', expectedDiskSha256: sourceHash,
    buffer: bufferText !== null && bufferRevision !== null ? {revision: bufferRevision, text: bufferText} : null, selection: sourceSelection}]};
  const request = (text: string) => ({resources: [], userInput: [], conversationId: conversation, requestId: randomUUID(), text, context,
    retrieval: null, sessionConfig: null, turnConfig: null, model: structuredClone(writingSelection)});
  const record = await step('Setup', writing.prepare(models, request(`You must call research_read_source exactly once for sourceId ${sourceId} before answering. Do not answer from memory or metadata. After the tool returns, reply with only the verification code contained in that source.`)));
  check(record.record.input.model.providerId === 'openai' && record.record.input.model.modelId === 'gpt-5.6-terra', 'Setup');
  const turnId = record.record.turn_id, model = record.record.input.model, profile = executionProfile(model, 'chatGptDefault');
  const admission = await step('Admission', writing.startConfirmed(service, record, {receipt: {conversation_id: conversation, request_id: record.record.request_id, manuscript_id: manuscript}, contextSnapshotId: record.record.context_snapshot_id, model}, profile));
  check(admission.kind === 'Started', 'Admission'); const task = await admission.owned.task.wait(), projection = await step('Projection', service.open(ConversationId.fromUuid(conversation))), turn = projection.turn(turnId); check(turn, 'Projection');
  const items = [...turn.items.values()]; check(items.some(item => item.kind.type === 'toolCall' && item.kind.name === 'research_read_source'), 'MissingToolCall');
  check(items.some(item => item.kind.type === 'toolResult' && item.kind.isError === false && item.text.includes(expectedCode)), 'MissingToolResult');
  check(items.some(item => item.kind.type === 'assistantMessage' && item.text.trim() !== ''), 'MissingAnswer');
  if (turn.outcome !== 'completed') throw new AcceptanceError(task === 'Failed' ? 'Task' : 'Projection'); check(task === 'Completed', 'Task');
  if (reopenBetweenTurns) {
    // Original drops all old session/database owners before reopening. The real
    // Node owner must expose this disposal; no GC/finalizer/no-op is substituted.
    await service.shutdown(); await store.sharedAgentConnection().close();
    store = await AppStore.forTest(await step('Setup', sqlite3.open(databasePath)), objectsPath); service = await step('Setup', AgentSessionService.fromAppStore(store));
    models = AgentModelResolver.fromAppStore(store, JsonCredentialStore.fromPath(join(work, 'credentials.json'))).withChatgpt(new AgentChatGptAuthentication(bridge));
    writing = WritingSubmissionService.fromAppStore(store).withModelResolver(models);
  }
  const second = await step('Setup', writing.prepare(models, request(`You must call research_read_source exactly once for sourceId ${sourceId} before answering. Do not answer from memory or metadata. After the tool returns, reply with only the verification code contained in that source again.`)));
  const secondTurnId = second.record.turn_id, secondModel = second.record.input.model;
  const secondAdmission = await step('Admission', writing.startConfirmed(service, second, {receipt: {conversation_id: conversation, request_id: second.record.request_id, manuscript_id: manuscript}, contextSnapshotId: second.record.context_snapshot_id, model: secondModel}, executionProfile(secondModel, 'chatGptDefault')));
  check(secondAdmission.kind === 'Started', 'Admission'); check(await secondAdmission.owned.task.wait() === 'Completed', 'Task');
  const secondTurn = (await step('Projection', service.open(ConversationId.fromUuid(conversation)))).turn(secondTurnId); check(secondTurn, 'Projection');
  const secondItems = [...secondTurn.items.values()]; check(secondTurn.outcome === 'completed' && secondItems.some(item => item.kind.type === 'toolCall' && item.kind.name === 'research_read_source') && secondItems.some(item => item.kind.type === 'assistantMessage' && item.text.trim() !== ''), 'Projection');
  const disk = () => readFile(join(store.manuscriptDirectory(), manuscript, 'source/main.tex'));
  if (!includeChild) {check(sha256Hex(await step('Setup', disk())) === sourceHash, 'Application'); return;}
  const childRequest = await step('Setup', writing.prepare(models, request('Call research_spawn_subtask exactly once with the prompt `Reply with only CHILD_OK.`. After the child task is started, reply with only CHILD_STARTED.')));
  const childParentTurnId = childRequest.record.turn_id, childModel = childRequest.record.input.model;
  const childAdmission = await step('Admission', writing.startConfirmed(service, childRequest, {receipt: {conversation_id: conversation, request_id: childRequest.record.request_id, manuscript_id: manuscript}, contextSnapshotId: childRequest.record.context_snapshot_id, model: childModel}, executionProfile(childModel, 'chatGptDefault')));
  check(childAdmission.kind === 'Started', 'Admission'); check(await childAdmission.owned.task.wait() === 'Completed', 'Task');
  const childParent = (await step('Projection', service.open(ConversationId.fromUuid(conversation)))).turn(childParentTurnId); check(childParent, 'ChildTurnMissing');
  let response: ReturnType<typeof object> | null = null;
  for (const item of childParent.items.values()) if (item.kind.type === 'toolResult' && item.kind.isError === false) {
    try {response = object(decodeJsonValue(Buffer.from(item.text))); break;} catch {}
  }
  check(typeof response?.childConversationId === 'string', 'ChildToolResultMissing'); const childId = normalizeUuid(response.childConversationId);
  check(typeof response.turnId === 'string', 'ChildTurnMissing'); const childTurnId = normalizeUuid(response.turnId);
  let found: ReturnType<typeof projection.turn> | null = null;
  for (let attempt = 0; attempt < 120; attempt++) {const candidate = (await step('Projection', service.open(ConversationId.fromUuid(childId)))).turn(childTurnId); if (candidate && candidate.outcome !== null) {found = candidate; break;} await sleep(500);}
  check(found, 'ChildTurnTimeout'); check(found.outcome === 'completed', 'ChildOutcome'); check([...found.items.values()].some(item => item.kind.type === 'assistantMessage' && item.text.trim() !== ''), 'ChildAnswerMissing');
  check(sha256Hex(await step('Setup', disk())) === sourceHash, 'Application');
}
