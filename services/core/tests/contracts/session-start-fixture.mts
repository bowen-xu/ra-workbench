/** The first model request of the kinds of session Core starts by itself, over a real
 * store with a synthetic transport. `session-start.test.mts` holds what each request
 * carried before the start flows were merged into one (plan 5.18, third step). */
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {checkModelSignal, ModelTransport, type ModelCapabilities, type ModelRequest, type ModelStream, type ModelStreamEvent, type ToolDefinition} from '@research-assistant/agent-core/model';
import type {ModelIdentity} from '@research-assistant/agent-core/protocol';
import {encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import {OwnedToolRegistration} from '@research-assistant/agent-core/tool-registry';
import type {AgentExecutionProfile} from '../../src/agent/execution-profile.mts';
import type {AppStore} from '../../src/storage/app-store.mts';
import {RejectingToolExecutor} from '../../src/agent/composed-tools.mts';
import {registrationWithHooks} from '../../src/agent/host-execution.mts';
import {SqliteSubmissionStore} from '../../src/agent/repository/submissions.mts';
import {SqliteSteeringStore} from '../../src/agent/repository/steering.mts';
import {startPrepared, type SessionKind} from '../../src/agent/session-start.mts';
import {pluginToolSource, type PluginToolCall} from '../../src/agent/plugin-tools.mts';
import {GENERAL, NOTES} from '../../src/agent/host-instructions.mts';
import type {HookWorkspaceHandle} from '../../src/agent/compaction-hook-factory.mts';
import {executionModeForModel, executionProfileForHost} from '../../src/agent/execution-profile.mts';
import * as contextStart from '../../src/agent/context-session/start.mts';
import * as contextSession from '../../src/agent/context-session/index.mts';
import {AgentSessionService, SqliteConversationStore, Transport, confirmation, saved} from '../original/agent/note-submission-original/runner-fixture.mts';
import {fixture, withDb, type Fixture} from '../original/agent/note-submission-original/fixture.mts';
import * as noteStart from '../original/agent/note-start-test-bindings.mts';

export {fixture, type Fixture};
/** One tool a selected package declares, which both kinds must offer the model. */
export const TOOL = 'sample-lookup__lookup';
const PARAMETERS = {type: 'object', properties: {}};
function withTool(store: AppStore): AppStore {
  return store.withAgentToolSource(pluginToolSource([{pluginId: 'sample-lookup', packageKey: 'a'.repeat(64), agentTools: [{name: 'lookup', description: 'Look up one entry.', parameters: PARAMETERS, operation: 'lookup_entry', capability: 'sample.storage'}]}],
    async (_call: PluginToolCall) => ({entries: []})));
}
function sessions(store: AppStore, name: string) {return new AgentSessionService(new SqliteConversationStore(store.sharedAgentConnection(), name));}
/** A transport that answers the first request with a sentence and records every request. */
function answer(record: SubmissionRecord): Transport {
  return new Transport([[{kind: 'started', responseId: 'answer', actualModel: structuredClone(record.input.model)}, {kind: 'textDelta', text: 'Done.'}, {kind: 'completed', reason: 'stop', endTurn: null}]]);
}
const completed = async (task: Promise<string>) => {assert.equal(await task, 'Completed');};

/** A note session over a page, as the application starts it: the kind's tools, the
 * child tool and the host's hooks are prepared with the model resolver. */
export async function note(f: Fixture): Promise<Carried> {
  const store = withTool(f.store), record = await saved(f), transport = answer(record);
  const admitted = await noteStart.startSelectedWithToolsFactory(store, f.models, sessions(store, 'session-start-note'), noteStart.intoSelected(confirmation(f, record)), async () => transport);
  assert.equal(admitted.kind, 'Started'); if (admitted.kind !== 'Started') assert.fail('the turn must start');
  await completed(admitted.owned.task.wait());
  assert.equal(transport.requests.length, 1);
  return carried(transport.requests[0]!);
}

/** A general session over a context the session selected, as the application starts it
 * once its transport is prepared: no host tools and no hooks. */
/** A general session's saved submission over a context the session selected, in a conversation of its own. */
async function general(f: Fixture): Promise<{conversation: string; record: SubmissionRecord; profile: AgentExecutionProfile; store: AppStore}> {
  const conversation = randomUUID();
  await withDb(f, db => db.run("insert into agent_conversations(id,title) values(?1,'General')", [conversation]));
  const store = withTool(f.store);
  const prepared = await contextSession.prepareContext(store, f.models, {conversationId: conversation, requestId: randomUUID(), text: 'List the sources', userInput: [], resources: [{kind: 'note', resourceId: f.page}], retrieval: null, model: {provider_id: 'deepseek', model_id: 'deepseek-v4-pro', reasoning_effort: null, service_tier: null}, queue: null});
  const record = await contextSession.restore(store, {conversationId: prepared.conversationId, requestId: prepared.requestId});
  const profile = executionProfileForHost(record.input.model, executionModeForModel(record.input.model, record.input.reasoningEffort), 'General').withSubmissionCompaction(record.input);
  return {conversation, record, profile, store};
}
export async function context(f: Fixture): Promise<Carried> {
  const {conversation, record, profile, store} = await general(f), service = sessions(store, 'session-start-context');
  const transport = answer(record);
  const response = await contextStart.startTransport(store, f.models, service, {conversationId: conversation, requestId: record.request_id, contextSnapshotId: record.context_snapshot_id, queue: null, resumeQueue: false}, record, profile, transport);
  // The admission returns once the turn is owned; the request is recorded when the turn begins.
  assert.equal(response.alreadyStarted, false);
  const receipt = service.tasks().findTurnReceipt(conversation, response.turnId);
  assert.ok(receipt !== null); if (receipt === null) assert.fail('the turn must be owned');
  await completed(receipt.wait());
  assert.equal(transport.requests.length, 1);
  return carried(transport.requests[0]!);
}
/** Two note sessions finished by the one tail directly, each over its own store, with
 * the kind's own tools left out so that only what the tail adds is seen: `registered`
 * has the tail register the host's execution tools; `own` composes them itself and hands
 * the tail their hook workspace (`workspace`, `executionTools: false`). What the two
 * first requests carry must be the same, and what every kind shares must be there. The
 * tail reports a failed step with what it failed with. */
export async function ownWorkspace(t: Parameters<typeof fixture>[0]): Promise<readonly [Carried, Carried]> {
  const run = async (mode: 'registered' | 'own'): Promise<Carried> => {
    const f = await fixture(t, true), store = withTool(f.store), record = await saved(f), transport = answer(record), service = sessions(store, 'session-start-' + mode);
    const profile = executionProfileForHost(record.input.model, 'deepSeekNonThinking', 'Notes').withSubmissionCompaction(record.input);
    const kind: SessionKind = {host: 'Notes', instructions: NOTES, executionTools: mode === 'registered', hooks: false};
    let tools = OwnedToolRegistration.new([], new RejectingToolExecutor()), workspace: HookWorkspaceHandle | undefined;
    if (mode === 'own') ({tools, workspace} = await registrationWithHooks(store, record, service, tools));
    const admitted = await startPrepared(store, f.models, service, kind, {record, profile, transport, mcp: null, tools, ...(workspace === undefined ? {} : {workspace})},
      execution => execution.startWithSteering(service, SqliteSubmissionStore.forApp(store), record.conversation_id, record.request_id, new SqliteSteeringStore(store.sharedAgentConnection())),
      (phase, cause) => new Error('the tail could not prepare the turn at ' + phase, {cause}));
    assert.equal(admitted.kind, 'Started'); if (admitted.kind !== 'Started') assert.fail('the turn must start');
    await completed(admitted.owned.task.wait());
    assert.equal(transport.requests.length, 1);
    return carried(transport.requests[0]!);
  };
  return [await run('registered'), await run('own')];
}
/** What the first request carries that the start flow decides: the instructions and
 * the tools it hands the execution owner. The turn's own identity is left out. */
export interface Carried {
  readonly system: readonly string[];
  readonly tools: readonly ToolDefinition[];
  readonly messages: number;
  readonly model: ModelIdentity;
  readonly maxOutputTokens: number;
  readonly parallelToolCalls: boolean;
  readonly reasoningEffort: string | null;
}
export function carried(request: ModelRequest): Carried {
  return {system: request.messages.flatMap(message => message.kind === 'system' ? [message.text] : []), tools: request.tools, messages: request.messages.length,
    model: request.model, maxOutputTokens: request.maxOutputTokens, parallelToolCalls: request.parallelToolCalls, reasoningEffort: request.reasoningEffort};
}
/** A digest of text, or of a value as canonical JSON. */
export function digest(value: string | JsonValue): string {return createHash('sha256').update(typeof value === 'string' ? value : encodeCanonicalJsonValue(value)).digest('hex');}
/** The tools by the names the model sees them under: `<namespace>__<name>`, or the name alone. */
export function names(tools: readonly ToolDefinition[]): string[] {
  return tools.map(tool => `${tool.namespace === null ? '' : `${tool.namespace}__`}${tool.name}`).sort();
}
/** Answers the first request with one call of `research_read_source` over the given
 * source, then never answers the next: the application stops while the model is asked
 * again after a tool call. `waiting` settles when that next request arrives. */
export class WaitingTransport extends ModelTransport {
  readonly requests: ModelRequest[] = [];
  private announced!: () => void;
  readonly waiting = new Promise<void>(resolve => {this.announced = resolve;});
  constructor(private readonly sourceId: string) {super();}
  capabilities(): ModelCapabilities {return {vision: false, tools: true, parallelTools: false, reasoningEfforts: []};}
  async start(request: ModelRequest, signal?: AbortSignal): Promise<ModelStream> {
    checkModelSignal(signal); this.requests.push(request);
    if (this.requests.length === 1) {
      let events: ModelStreamEvent[] = [{kind: 'started', responseId: 'first', actualModel: structuredClone(request.model)},
        {kind: 'toolCallStarted', callId: 'read', name: 'research_read_source'}, {kind: 'toolArgumentsDelta', callId: 'read', delta: JSON.stringify({sourceId: this.sourceId})},
        {kind: 'toolCallCompleted', callId: 'read'}, {kind: 'completed', reason: 'toolCalls', endTurn: null}];
      return {async next() {return events.shift() ?? null;}, async [Symbol.asyncDispose]() {events = [];}} as ModelStream;
    }
    this.announced();
    return new Promise((_resolve, reject) => {signal?.addEventListener('abort', () => {try {checkModelSignal(signal);} catch (error) {reject(error);}}, {once: true});});
  }
}
