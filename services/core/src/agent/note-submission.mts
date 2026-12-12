// Original agent/note_submission.rs, c54f796: saved-note admission to the unique immutable submission owner.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, isJsonObject, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { UserInput } from '@research-assistant/agent-api';
import { UserInputSerde } from '@research-assistant/workbench-backend-sdk/agent-shapes';
import { isNilUuid, rustTrim } from '@research-assistant/agent-core/primitives';
import { assembleContextText, ContextIdentity } from '@research-assistant/agent-core/context';
import type { InstructionConfigPatch } from '@research-assistant/agent-core/config';
import type { SubmissionInput, SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { AppStore } from '../storage/index.mts';
import type { Connection } from '../storage/connection.mts';
import { NoteContextRequestSerde, type NoteContextRequest, NoteContextError } from '../notes/agent-context.mts';
import { ModelSelectionSerde, toAgentModelSelection, type AgentModelResolver, type ModelSelection } from './model.mts';
import { ConfigOverrideSerde, freezeRemoteCompaction, intoPatch, type ConfigOverride } from './config.mts';
import { insertIn, read } from './repository/submissions.mts';
import { WorkerRetention } from './repository/catalog/worker-retention.mts';
import { RetrievalSelectionSerde, RetrievalScope, RetrievalContextError, consumeIn, type RetrievalSelection } from './retrieval-context.mts';
import { freezeApplication, validateMentions } from './skills/injection.mts';
import { freezeGrants } from './skills/steering.mts';
import { Resource, Selection, SourceReceipt, materializeContexts } from './note-submission/source.mts';
import { observeNoteSessionTargetFromStore, type NoteSessionTargetObservation } from '../notes/linked-source-questions.mts';
import * as profile from './note-submission/profile.mts';

export * as source from './note-submission/source.mts';
export * as recovery from './note-submission/recovery.mts';

export interface SelectedRequest {
  conversationId: string;
  requestId: string;
  text: string;
  userInput: readonly UserInput[];
  context: Selection;
  retrieval: RetrievalSelection | null;
  model: ModelSelection | null;
  sessionConfig: InstructionConfigPatch | null;
  turnConfig: InstructionConfigPatch | null;
}

export interface PrepareRequest {
  conversationId: string;
  requestId: string;
  text: string;
  userInput: readonly UserInput[];
  context: NoteContextRequest;
  retrieval: RetrievalSelection | null;
  model: ModelSelection | null;
  sessionConfig: ConfigOverride | null;
  turnConfig: ConfigOverride | null;
}
export const PrepareRequestSerde = defineSerde<PrepareRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    text: { shape: { kind: 'string' } },
    userInput: { shape: { kind: 'array', item: UserInputSerde.shape }, default: [] },
    context: { shape: { kind: 'ref', resolve: () => NoteContextRequestSerde.shape } },
    retrieval: { shape: { kind: 'option', item: RetrievalSelectionSerde.shape }, default: null },
    model: { shape: { kind: 'option', item: ModelSelectionSerde.shape } },
    sessionConfig: { shape: { kind: 'option', item: ConfigOverrideSerde.shape }, default: null },
    turnConfig: { shape: { kind: 'option', item: ConfigOverrideSerde.shape }, default: null },
  },
});

export interface Receipt {
  conversationId: string;
  requestId: string;
  pageId: string;
}
export const ReceiptSerde = defineSerde<Receipt>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    pageId: { shape: { kind: 'uuid' } },
  },
});
const MESSAGES = {
  InvalidInput: 'invalid note submission',
  Unbound: 'note conversation binding unavailable',
  Conflict: 'note submission changed; refresh the selected source',
  Budget: 'note submission source exceeds its budget',
  ModelUnavailable: 'note model configuration unavailable',
  ProfileUnavailable: 'note instruction profile configuration unavailable',
  Unavailable: 'note submission unavailable',
} as const;

export class Error extends globalThis.Error {
  constructor(readonly kind: keyof typeof MESSAGES) {
    super(MESSAGES[kind]);
    this.name = 'NoteSubmissionError';
  }
  toJSON(): JsonValue {
    return this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1);
  }
}
export const ErrorSerde = defineSerde<Error>({
  kind: 'custom',
  read() {
    throw new globalThis.Error('note submission error is serialize-only');
  },
  write(value) {
    return (value as Error).toJSON();
  },
});
export const prepare = (store: AppStore, models: AgentModelResolver, request: PrepareRequest): Promise<SubmissionRecord> => prepareSelected(store, models, {
  conversationId: request.conversationId,
  requestId: request.requestId,
  text: request.text,
  userInput: request.userInput,
  context: Selection.Page(request.context),
  retrieval: request.retrieval,
  model: request.model,
  sessionConfig: request.sessionConfig === null ? null : intoPatch(request.sessionConfig),
  turnConfig: request.turnConfig === null ? null : intoPatch(request.turnConfig),
});

export async function prepareSelected(store: AppStore, models: AgentModelResolver, request: SelectedRequest): Promise<SubmissionRecord> {
  return prepareSelectedWith(store, models, request, async (tx, receipt, input) => {
    try {
      return await insertIn(tx, receipt.conversationId, receipt.requestId, input);
    } catch (cause) {
      throw submissionError(cause);
    }
  });
}
type Persist<T> = (tx: Connection, receipt: SourceReceipt, input: SubmissionInput) => Promise<T>;

async function owned<T>(operation: () => Promise<T>): Promise<T> {
  const retention = new WorkerRetention();
  let result: {
    ok: true;
    value: T;
  } | {
    ok: false;
    error: unknown;
  };
  try {
    result = await retention.spawn(async () => {
      try {
        return { ok: true as const, value: await operation() };
      } catch (error) {
        return { ok: false as const, error };
      }
    });
  } catch {
    throw new Error('Unavailable');
  } finally {
    await retention[Symbol.asyncDispose]();
  }
  if (!result.ok)
    throw result.error;
  return result.value;
}

async function transaction<T>(store: AppStore, behavior: 'IMMEDIATE' | 'DEFERRED', commit: boolean, operation: (tx: Connection) => Promise<T>): Promise<T> {
  let guard;
  try {
    guard = await store.connection();
  } catch {
    throw new Error('Unavailable');
  }
  const db = guard.raw;
  let active = false;
  try {
    try {
      await db.exec('BEGIN ' + behavior);
      active = true;
    } catch {
      throw new Error('Unavailable');
    }
    const result = await operation(db);
    if (commit) {
      try {
        await db.exec('COMMIT');
        active = false;
      } catch {
        throw new Error('Unavailable');
      }
    }
    return result;
  } finally {
    if (active) {
      try {
        await db.exec('ROLLBACK');
      } catch { /* Original transaction drop cleanup. */
        /* Original transaction drop cleanup. */
      }
    }
    await guard.close();
  }
}
export const readTransaction = <T,>(store: AppStore, operation: (tx: Connection) => Promise<T>): Promise<T> => owned(() => transaction(store, 'DEFERRED', true, operation));

async function observeNoteTarget(store: AppStore, resource: Resource): Promise<NoteSessionTargetObservation | undefined> {
  try {
    return await observeNoteSessionTargetFromStore(store, { kind: resource.kind, id: resource.id() });
  } catch {
    throw new Error('Unavailable');
  }
}
/** The UI cannot supply persistence; normal and queue owners use their original caller-owned contract. */
export async function prepareSelectedWith<T>(store: AppStore, models: AgentModelResolver, request: SelectedRequest, persist: Persist<T>): Promise<T> {
  const receipt: SourceReceipt = {
    conversationId: request.conversationId,
    requestId: request.requestId,
    resource: request.context.resource(),
  };
  SourceReceipt.validate(receipt);
  try {
    request.context.validate();
  } catch (cause) {
    throw contextError(cause);
  }
  if (rustTrim(request.text) === '' || Buffer.byteLength(request.text) > 1048576) {
    throw new Error('InvalidInput');
  }
  const observed = await observeNoteTarget(store, receipt.resource);
  await owned(async () => {
    let guard;
    try {
      guard = await store.connection();
    } catch {
      throw new Error('Unavailable');
    }
    try {
      await SourceReceipt.checkBinding(receipt, guard.raw, observed);
    } finally {
      await guard.close();
    }
  });
  let model;
  try {
    model = await models.prepare('Notes', request.model === null ? null : toAgentModelSelection(request.model));
  } catch {
    throw new Error('ModelUnavailable');
  }
  const identity = model.identity();
  const reasoningEffort = model.reasoningEffort();
  const serviceTier = model.serviceTier();
  return owned(() => transaction(store, 'IMMEDIATE', true, async (tx) => {
    await SourceReceipt.checkBinding(receipt, tx, observed);
    const contexts = await materializeContexts(tx, request.context, request.userInput, observed);
    if (request.retrieval !== null) {
      const source = store.retrievalTraceSource();
      if (source === null)
        throw new Error('Unavailable');
      let retrieved;
      try {
        retrieved = await consumeIn(source, tx, request.retrieval, RetrievalScope.Note(receipt.resource.id(), receipt.resource.anchorKey()));
      } catch (cause) {
        if (!(cause instanceof RetrievalContextError))
          throw cause;
        throw new Error(cause.kind === 'Invalid' ? 'InvalidInput' : 'Conflict');
      }
      contexts.push(retrieved);
    }
    try {
      assembleContextText(ContextIdentity.new('notes', receipt.resource.id(), contexts[0]!.revision), request.requestId, contexts);
    } catch {
      throw new Error('InvalidInput');
    }
    const [instructions, instructionConfigs] = await profile.freeze(store.agentConfigurationDirectory(), receipt.resource, [request.sessionConfig, request.turnConfig]);
    let skills, skillInstructions;
    try {
      [skills, skillInstructions] = await freezeApplication(store.agentConfigurationDirectory(), request.text, request.userInput);
    } catch {
      throw new Error('Unavailable');
    }
    try {
      await validateMentions(store, tx, request.userInput, contexts);
    } catch {
      throw new Error('Conflict');
    }
    let remoteCompactionV2;
    try {
      remoteCompactionV2 = await freezeRemoteCompaction(store.agentConfigurationDirectory(), identity);
    } catch {
      throw new Error('Unavailable');
    }
    const result = await persist(tx, receipt, {
      remoteCompactionV2,
      userInput: request.userInput,
      skillInstructions,
      text: request.text,
      model: identity,
      reasoningEffort,
      serviceTier,
      context: contexts,
      instructions,
      instructionConfigs,
      skills,
    });
    let record;
    try {
      record = await read(tx, receipt.conversationId, receipt.requestId);
    } catch (cause) {
      throw submissionError(cause);
    }
    if (record !== null) {
      try {
        await freezeGrants(tx, store, record);
      } catch {
        throw new Error('Unavailable');
      }
    }
    return result;
  }));
}

export function validateReceipt(receipt: Receipt): void {
  if ([receipt.conversationId, receipt.requestId, receipt.pageId].some(isNilUuid)) {
    throw new Error('InvalidInput');
  }
}

export async function restore(store: AppStore, receipt: Receipt): Promise<SubmissionRecord> {
  validateReceipt(receipt);
  return restoreSelected(store, {
    conversationId: receipt.conversationId,
    requestId: receipt.requestId,
    resource: Resource.Page(receipt.pageId),
  });
}

export async function restoreSelected(store: AppStore, receipt: SourceReceipt): Promise<SubmissionRecord> {
  SourceReceipt.validate(receipt);
  const observed = await observeNoteTarget(store, receipt.resource);
  return owned(() => transaction(store, 'DEFERRED', false, async (tx) => {
    await SourceReceipt.checkBinding(receipt, tx, observed);
    let record;
    try {
      record = await read(tx, receipt.conversationId, receipt.requestId);
    } catch (cause) {
      throw submissionError(cause);
    }
    if (record === null)
      throw new Error('Unavailable');
    validateRecord(record, receipt.resource);
    return record;
  }));
}

export function validateRecord(record: SubmissionRecord, resource: Resource): void {
  const contexts = record.input.context;
  if (contexts.some(source => source.kind !== 'note' && source.kind !== 'retrieval') || contexts.filter(source => source.kind === 'note').length !== 1 || contexts.filter(source => source.kind === 'retrieval').length > 1) {
    throw new Error('Unbound');
  }
  const source = contexts.find(source => source.kind === 'note')!;
  let anchor;
  try {
    if (source.anchor === null)
      throw new Error('Unavailable');
    anchor = decodeJsonValue(Buffer.from(source.anchor));
  } catch {
    throw new Error('Unavailable');
  }
  if (source.kind !== 'note' || source.resourceId !== resource.id() || !isJsonObject(anchor) || anchor[resource.anchorKey()] !== resource.id() || resource.kind === 'reading' && source.sourceId !== 'reading-note:' + resource.id()) {
    throw new Error('Unbound');
  }
  for (const retrieval of contexts.filter(source => source.kind === 'retrieval')) {
    let value;
    try {
      if (retrieval.anchor === null)
        throw new Error('Unavailable');
      value = decodeJsonValue(Buffer.from(retrieval.anchor));
    } catch {
      throw new Error('Unavailable');
    }
    const trace = isJsonObject(value) ? value.traceId : undefined;
    const query = isJsonObject(value) ? value.query : undefined;
    if (typeof trace !== 'string' || typeof query !== 'string' || trace === '' || query === '' || retrieval.resourceId !== resource.id() || retrieval.revision !== 'trace:' + trace || retrieval.sourceId !== 'retrieval:' + trace || !isJsonObject(value) || value[resource.anchorKey()] !== resource.id()) {
      throw new Error('Unbound');
    }
  }
  profile.validate(record.input, resource);
}

export async function checkBinding(db: Connection, conversation: string, page: string, isSourced?: boolean): Promise<void> {
  if (isSourced === true)
    throw new Error('Unbound');
  let allowed;
  try {
    allowed = isSourced === false
      ? (await db.get("select exists(select 1 from agent_conversation_bindings b\n         join agent_conversations c on c.id=b.conversation_id join note_pages n on n.id=b.resource_id\n         where b.conversation_id=?1 and b.resource_kind='note' and b.resource_id=?2\n         and c.archived=0 and n.status='active') as allowed", [conversation, page]))?.allowed
      : (await db.get("select exists(select 1 from agent_conversation_bindings b\n         join agent_conversations c on c.id=b.conversation_id join note_pages n on n.id=b.resource_id\n         where b.conversation_id=?1 and b.resource_kind='note' and b.resource_id=?2\n         and c.archived=0 and n.status='active'\n         and not exists(select 1 from reading_note_sources s where s.page_id=n.id)) as allowed", [conversation, page]))?.allowed;
  } catch {
    throw new Error('Unavailable');
  }
  if (!Boolean(allowed))
    throw new Error('Unbound');
}

export function contextError(cause: unknown): Error {
  if (!(cause instanceof NoteContextError))
    throw cause;
  return new Error(cause.kind);
}

export function submissionError(cause: unknown): Error {
  const code = cause !== null && typeof cause === 'object' && 'code' in cause ? cause.code : '';
  return new Error(code === 'InvalidInput' ? 'InvalidInput' : code === 'Conflict' ? 'Conflict' : 'Unavailable');
}
