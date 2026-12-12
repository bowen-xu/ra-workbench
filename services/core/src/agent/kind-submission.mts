import { createHash } from 'node:crypto';
/** A submission of a kind a package provides (plan 4.5, third extension point; plan 5.18,
 * third step, fifth item). The conversation is bound to a resource of the kind, and the
 * request states the scope the submission is about, which only the package that provides
 * the kind reads (`kind-submission/scope.mts`). The package prepares the submission in a
 * transaction of its own, settling Core's records through the `core.agent-sessions`
 * participant, and confirms the scope of a saved submission before Core restores it. Core
 * keeps what is its own: the binding, the record, the host's part of the input and the
 * receipt of the preparation. */
import { defineSerde, type Shape } from '@research-assistant/workbench-backend-sdk/serde';
import { UserInputSerde } from '@research-assistant/workbench-backend-sdk/agent-shapes';
import { decodeJsonValue, encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { CatalogError, ConversationBindingSerde, type ConversationBinding } from '@research-assistant/agent-core/conversation';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import type { UserInput } from '@research-assistant/agent-api';
import { SubmissionInputSerde, type SubmissionInput, type SubmissionRecord } from '@research-assistant/agent-core/submission';
import { isJsonObject, isNilUuid } from '@research-assistant/agent-core/primitives';
import type { AppStore } from '../storage/index.mts';
import type { Connection } from '../storage/connection.mts';
import { SqlImmediateFailure, type ReceiptIdentity, type SqlFailureKind } from '../data-interface/sql-immediate/types.mts';
import { PluginDataError, PluginDeclaredError } from '../plugin-data/errors.mts';
import { AgentHost, type AgentModelResolver, ModelSelectionSerde, toAgentModelSelection, type ModelSelection } from './model.mts';
import { ConfigOverrideSerde, type ConfigOverride, freezeRemoteCompaction, intoPatch } from './config.mts';
import { read } from './repository/submissions.mts';
import { freezeApplication } from './skills/injection.mts';
import { freeze } from './config/profile-snapshot.mts';
import { ProfileKind } from './config/profiles.mts';
import { WorkerRetention } from './repository/catalog/worker-retention.mts';
import * as skillApplication from './skills/application.mts';
import * as profileSnapshot from './config/profile-snapshot.mts';
import { bindingKinds, SessionKindFailure, type SessionKindProviders, type SessionPreparation, type SettledPreparation } from './session-kinds.mts';
import { ScopeShape, type Scope } from './kind-submission/scope.mts';
import * as prepareStatus from './kind-submission/prepare-status.mts';

export { ScopeShape, type Scope } from './kind-submission/scope.mts';
import { UnknownSerde, type Unknown } from './kind-submission/transaction.mts';
import { unmanaged } from '../data-interface/sql-immediate/kernel.mts';

export * as transaction from './kind-submission/transaction.mts';
export * as prepareStatus from './kind-submission/prepare-status.mts';
const uuid: Shape = { kind: 'uuid' };
const text: Shape = { kind: 'string' };

export interface PrepareRequest {
  conversationId: string;
  requestId: string;
  binding: ConversationBinding;
  scope: Scope;
  text: string;
  userInput: readonly UserInput[];
  model: ModelSelection | null;
  sessionConfig: ConfigOverride | null;
  turnConfig: ConfigOverride | null;
}
// The model selection is resolved lazily, like the retrieval selection: this module is reached from the model module's own import graph, and must not read its exports while they are being initialised.
export const PrepareRequestSerde = defineSerde<PrepareRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: uuid },
    requestId: { shape: uuid },
    binding: { shape: ConversationBindingSerde.shape },
    scope: { shape: ScopeShape },
    text: { shape: text },
    userInput: { shape: { kind: 'array', item: UserInputSerde.shape }, default: [] },
    model: { shape: { kind: 'option', item: { kind: 'ref', resolve: () => ModelSelectionSerde.shape } } },
    sessionConfig: { shape: { kind: 'option', item: ConfigOverrideSerde.shape }, default: null },
    turnConfig: { shape: { kind: 'option', item: ConfigOverrideSerde.shape }, default: null },
  },
});

export interface Receipt {
  conversationId: string;
  requestId: string;
  binding: ConversationBinding;
  scope: Scope;
}
export const ReceiptSerde = defineSerde<Receipt>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: uuid },
    requestId: { shape: uuid },
    binding: { shape: ConversationBindingSerde.shape },
    scope: { shape: ScopeShape },
  },
});
const MESSAGES = {
  InvalidInput: 'invalid submission',
  Unbound: 'conversation binding unavailable',
  Conflict: 'the scope of the submission changed; review the selected sources again',
  ModelUnavailable: 'model configuration unavailable',
  Budget: 'submission source exceeds its budget',
  Unavailable: 'submission unavailable',
  OutcomeUnknown: 'submission outcome unknown',
  Storage: 'submission storage failure',
} as const;

export class StorageFailure {
  constructor(readonly code: string, readonly operationId: string, readonly epoch: string | null, readonly sqlFence: string | null, readonly phase: string, readonly safeCause: string, readonly sqliteCode: string | null, readonly sqliteExtendedCode: number | null) { }
  toJSON(): JsonValue {
    return {
      code: this.code,
      reason: {
        operationId: this.operationId,
        epoch: this.epoch,
        sqlFence: this.sqlFence,
        phase: this.phase,
        safeCause: this.safeCause,
        sqliteCode: this.sqliteCode,
        sqliteExtendedCode: this.sqliteExtendedCode === null ? null : BigInt(this.sqliteExtendedCode),
      },
    };
  }
}

export class Error extends globalThis.Error {
  constructor(readonly kind: keyof typeof MESSAGES, readonly detail: Unknown | StorageFailure | null = null) {
    super(MESSAGES[kind]);
    this.name = 'KindSubmissionError';
  }
  code(): string {
    return this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1);
  }
  toJSON(): JsonValue {
    if (this.kind === 'Storage') {
      return { code: 'storage', reason: (this.detail as StorageFailure).toJSON() };
    }
    if (this.kind === 'OutcomeUnknown') {
      return { outcomeUnknown: decodeJsonValue(UnknownSerde.encode(this.detail as Unknown)) };
    }
    return this.code();
  }
}
// Original boundary only implements Serialize, never Deserialize.
export const ErrorSerde = defineSerde<Error>({
  kind: 'custom',
  read() {
    throw new globalThis.Error('submission error is serialize-only');
  },
  write(value) {
    return (value as Error).toJSON();
  },
});

export function storageError(error: unknown): Error {
  if (!(error instanceof SqlImmediateFailure))
    throw error;
  if (error.kind === 'Domain') {
    if (!(error.reason instanceof CatalogError))
      throw error;
    const kind = error.reason.code;
    return new Error(kind === 'InvalidInput' ? 'InvalidInput' : kind === 'NotFound' ? 'Unbound' : kind === 'Conflict' ? 'Conflict' : 'Unavailable');
  }
  const detail = error.diagnostic()!;
  return new Error('Storage', new StorageFailure(error.code, detail.operationId, detail.epoch, detail.sqlFence, detail.phase, detail.safeCause, detail.sqliteCode, detail.sqliteExtendedCode));
}

export class Preview {
  readonly schemaVersion = 1;
  constructor(readonly conversationId: string, readonly requestId: string, readonly binding: ConversationBinding, readonly scope: Scope, readonly turnId: string, readonly contextSnapshotId: string, readonly input: SubmissionInput) { }
  static fromRecord(record: SubmissionRecord, receipt: Receipt): Preview {
    return new Preview(record.conversation_id, record.request_id, structuredClone(receipt.binding), structuredClone(receipt.scope), record.turn_id, record.context_snapshot_id, record.input);
  }
}
export const PreviewSerde = defineSerde<Preview>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: uuid },
    requestId: { shape: uuid },
    binding: { shape: ConversationBindingSerde.shape },
    scope: { shape: ScopeShape },
    turnId: { shape: uuid },
    contextSnapshotId: { shape: uuid },
    input: { shape: SubmissionInputSerde.shape },
  },
});

export async function agentPrepareSubmission(store: AppStore, models: AgentModelResolver, request: PrepareRequest): Promise<Preview> {
  const receipt = requestReceipt(request);
  return Preview.fromRecord(await prepare(store, models, request), receipt);
}
export const agentPrepareSubmissionProven = (store: AppStore, models: AgentModelResolver, request: PrepareRequest, expectedEpoch: string | null): Promise<prepareStatus.Response> => prepareProven(store, models, request, expectedEpoch);

export async function prepareProven(store: AppStore, models: AgentModelResolver, request: PrepareRequest, expectedEpoch: string | null): Promise<prepareStatus.Response> {
  return prepareStatus.committed(request, ...(await prepareWithEpoch(store, models, request, expectedEpoch)));
}

export async function agentRestoreSubmission(store: AppStore, request: Receipt): Promise<Preview> {
  return Preview.fromRecord(await restore(store, request), request);
}

export async function prepare(store: AppStore, models: AgentModelResolver, request: PrepareRequest): Promise<SubmissionRecord> {
  return (await prepareWithEpoch(store, models, request, null))[0];
}

function requestReceipt(request: PrepareRequest): Receipt {
  return {
    conversationId: request.conversationId,
    requestId: request.requestId,
    binding: structuredClone(request.binding),
    scope: structuredClone(request.scope),
  };
}

async function owned<T>(operation: () => Promise<T>, failed: () => Error): Promise<T> {
  // Reuse the existing Core retained operation owner. Preserve the Rust join/domain error layers.
  const owner = new WorkerRetention();
  let outcome: {
    ok: true;
    value: T;
  } | {
    ok: false;
    error: unknown;
  };
  try {
    outcome = await owner.spawn(async () => {
      try {
        return { ok: true as const, value: await operation() };
      } catch (error) {
        return { ok: false as const, error };
      }
    });
  } catch {
    throw failed();
  } finally {
    await owner[Symbol.asyncDispose]();
  }
  if (!outcome.ok)
    throw outcome.error;
  return outcome.value;
}
/** The family of the receipt of a preparation, as the proof of the preparation names it. */
export const PREPARE_FAMILY = 'agent.submission.prepare';
/** The identity of the receipt of a preparation. The request is the operation; the
 * fingerprint covers the request and the expected epoch, so a request that is sent
 * again with other content does not settle as the first one. Computed by Core, and
 * relayed to the package that settles the receipt. */
export function preparationIdentity(request: PrepareRequest, expectedEpoch: string | null): ReceiptIdentity {
  const nil = '00000000-0000-0000-0000-000000000000';
  const invalid = (): never => {
    throw new Error('InvalidInput');
  };
  if (request.conversationId === nil || request.requestId === nil || Buffer.byteLength(request.text) > 1048576) {
    return invalid();
  }
  let bytes;
  try {
    bytes = encodeCanonicalJsonValue({
      schemaVersion: 1n,
      request: decodeJsonValue(PrepareRequestSerde.encode(request)),
      ...(expectedEpoch === null ? {} : { expectedEpoch }),
    });
  } catch {
    return invalid();
  }
  return {
    operationId: request.requestId,
    kind: PREPARE_FAMILY,
    version: 1,
    fingerprint: createHash('sha256').update(PREPARE_FAMILY + ':1:').update(bytes).digest(),
  };
}
/** The receipt of a preparation the package settled, as the proof of the preparation states it. */
export interface PreparedReceipt {
  readonly operationId: string;
  readonly epoch: string;
  readonly sqlFence: bigint;
  readonly replayed: boolean;
}
const settledReceipt = (request: PrepareRequest, settled: SettledPreparation, replayed: boolean): PreparedReceipt => ({
  operationId: request.requestId,
  epoch: settled.epoch,
  sqlFence: BigInt(settled.sqlFence),
  replayed,
});
/** What Core states to the package that prepares a submission of the conversation's kind. */
export function preparationOf(request: PrepareRequest, expectedEpoch: string | null): Omit<SessionPreparation, 'host'> {
  const { kind, version, fingerprint } = preparationIdentity(request, expectedEpoch);
  return {
    conversationId: request.conversationId,
    requestId: request.requestId,
    receipt: {
      kind,
      version,
      fingerprint: Buffer.from(fingerprint).toString('hex'),
    },
    expectedEpoch,
    request: decodeJsonValue(PrepareRequestSerde.encode(request)),
  };
}
/** The provider of a kind, for a conversation bound to a resource under it. A conversation
 * not bound to the resource under that kind is not in a scope; a kind that no selected
 * package provides, or prepares, has no one to ask. */
export async function requirePreparation(store: AppStore, bound: {
  readonly conversationId: string;
  readonly binding: ConversationBinding;
}): Promise<{
  readonly kind: string;
  readonly providers: SessionKindProviders;
}> {
  let kinds: readonly string[];
  try {
    kinds = await bindingKinds(store, bound.conversationId, bound.binding.resourceId);
  } catch {
    throw new Error('Unavailable');
  }
  if (kinds.length === 0)
    throw new Error('Unbound');
  const providers = store.sessionKinds();
  if (kinds.length !== 1 || kinds[0] !== bound.binding.kind || providers === null || providers.provider(bound.binding.kind)?.prepare === undefined) {
    throw new Error('Unavailable');
  }
  return { kind: bound.binding.kind, providers };
}
const STORAGE_CLASSES: Readonly<Record<string, string>> = {
  invalid: 'DATA_SQL_INVALID',
  conflict: 'DATA_SQL_OPERATION_CONFLICT',
  corrupt: 'DATA_SQL_CORRUPT',
  unavailable: 'DATA_SQL_UNAVAILABLE',
};
/** A failure of the preparation's records, by its SQL class. */
export function preparationStorageFailure(request: PrepareRequest, code: SqlFailureKind | 'Unmanaged', phase: string, safeCause: string, detail: {
  readonly epoch?: string | null;
  readonly sqlFence?: string | null;
  readonly sqliteCode?: string | null;
  readonly sqliteExtendedCode?: number | null;
} = {}): Error {
  const codes: Record<SqlFailureKind | 'Unmanaged', string> = {
    Domain: 'DATA_SQL_DOMAIN',
    Invalid: 'DATA_SQL_INVALID',
    Unmanaged: 'DATA_SQL_UNMANAGED',
    Conflict: 'DATA_SQL_OPERATION_CONFLICT',
    Unknown: 'DATA_SQL_COMMIT_UNKNOWN',
    RecoveryRequired: 'DATA_SQL_RECOVERY_REQUIRED',
    Unavailable: 'DATA_SQL_UNAVAILABLE',
    Corrupt: 'DATA_SQL_CORRUPT',
  };
  return new Error('Storage', new StorageFailure(codes[code], request.requestId, detail.epoch ?? null, detail.sqlFence ?? null, phase, safeCause, detail.sqliteCode ?? null, detail.sqliteExtendedCode ?? null));
}
/** What the package answered about a preparation, as the error of the preparation. It
 * refuses a scope as `unbound` and a request as `invalid_input`; its other failures are
 * failures of records and keep the SQL class and diagnostics the package reports. */
export function preparationFailure(request: PrepareRequest, cause: unknown): Error {
  if (cause instanceof PluginDeclaredError) {
    if (cause.code === 'unbound')
      return new Error('Unbound');
    if (cause.code === 'invalid_input')
      return new Error('InvalidInput');
    const details = isJsonObject(cause.details) ? cause.details : {};
    const text = (field: string): string | undefined => typeof details[field] === 'string' ? details[field] as string : undefined;
    const integer = (field: string): number | undefined => typeof details[field] === 'number' && Number.isInteger(details[field]) ? details[field] as number : undefined;
    if (STORAGE_CLASSES[cause.code] !== undefined) {
      // The class is the one the package declared; the fields it reports are kept as they are.
      const kind = cause.code === 'corrupt' ? 'Corrupt' : cause.code === 'conflict' ? 'Conflict' : cause.code === 'invalid' ? 'Invalid' : 'Unavailable';
      const reported: {
        epoch?: string;
        sqlFence?: string;
        sqliteCode?: string;
        sqliteExtendedCode?: number;
      } = {};
      for (const field of ['epoch', 'sqlFence', 'sqliteCode'] as const) {
        const value = text(field);
        if (value !== undefined)
          reported[field] = value;
      }
      const extended = integer('sqliteExtendedCode');
      if (extended !== undefined)
        reported.sqliteExtendedCode = extended;
      return preparationStorageFailure(request, kind, text('phase') ?? 'submission-prepare', text('safeCause') ?? 'submission_preparation_unavailable', reported);
    }
    return new Error('Unavailable');
  }
  // The plugin machinery failed around the operation. Its outcome says whether the package's transaction may have committed.
  const unknown = !(cause instanceof PluginDataError) || cause.outcome === 'unknown';
  return preparationStorageFailure(request, unknown ? 'Unknown' : 'Unavailable', 'submission-prepare', unknown ? 'plugin_operation_outcome_unknown' : 'plugin_operation_unavailable');
}
/** Blocks the data owner until the application restarts, as Core does when its own SQL
 * operations find their records corrupt. */
export async function blockOwner(store: AppStore): Promise<void> {
  try {
    const guard = await store.connection();
    try {
      guard.requireRecovery();
    } finally {
      await guard.close();
    }
  } catch { /* The owner is already unavailable. */
    /* The owner is already unavailable. */
  }
}
/** Asks the provider of the conversation's kind, through the retained operation owner.
 * A corrupt record blocks the data owner unless the caller only reports. */
async function askPreparation<T>(store: AppStore, request: PrepareRequest, call: () => Promise<T>, reportOnly = false): Promise<T> {
  try {
    return await owned(call, () => new Error('Unavailable'));
  } catch (cause) {
    const failure = preparationFailure(request, cause);
    if (!reportOnly && failure.kind === 'Storage' && failure.detail instanceof StorageFailure && failure.detail.code === 'DATA_SQL_CORRUPT') {
      await blockOwner(store);
    }
    throw failure;
  }
}
/** The host's part of the record of a request: everything of its submission input but
 * the sources the package selects. Frozen before the package is asked, from the
 * configuration directory alone. The profile snapshot is the one of the binding, under
 * the key `<kind>:<resource>`. */
async function hostFacts(store: AppStore, request: PrepareRequest, model: readonly [ModelIdentity, string | null, string | null]): Promise<JsonValue> {
  const [identity, reasoningEffort, serviceTier] = model;
  const directory = store.agentConfigurationDirectory();
  const unavailable = (): never => {
    throw preparationStorageFailure(request, 'Unavailable', 'submission-prepare', 'submission_preparation_unavailable');
  };
  let skills;
  let skillInstructions;
  let instructions;
  let instructionConfigs;
  let remoteCompactionV2;
  try {
    [skills, skillInstructions] = await freezeApplication(directory, request.text, request.userInput);
  } catch {
    return unavailable();
  }
  try {
    [instructions, instructionConfigs] = await freeze(directory, ProfileKind.Reading, request.binding.kind + ':' + request.binding.resourceId, [
      request.sessionConfig === null ? null : intoPatch(request.sessionConfig),
      request.turnConfig === null ? null : intoPatch(request.turnConfig),
    ]);
  } catch {
    return unavailable();
  }
  try {
    remoteCompactionV2 = await freezeRemoteCompaction(directory, identity);
  } catch {
    return unavailable();
  }
  return decodeJsonValue(SubmissionInputSerde.encode({
    remoteCompactionV2,
    userInput: request.userInput,
    skillInstructions,
    text: request.text,
    model: identity,
    reasoningEffort,
    serviceTier,
    context: [],
    instructions,
    instructionConfigs,
    skills,
  }));
}
/** Core's own record of a request, read in Core's own transaction once the package has
 * settled it: the conversation is still bound, the record exists and is one the host
 * validates. */
export async function readPrepared(store: AppStore, request: PrepareRequest): Promise<SubmissionRecord> {
  return owned(async () => {
    let guard;
    try {
      guard = await store.connection();
    } catch {
      throw new Error('Unavailable');
    }
    const db = guard.raw;
    try {
      try {
        await db.exec('BEGIN DEFERRED');
      } catch {
        throw new Error('Unavailable');
      }
      try {
        await checkBound(db, request.conversationId, request.binding.resourceId);
        let record;
        try {
          record = await read(db, request.conversationId, request.requestId);
        } catch (cause) {
          throw submissionError(cause);
        }
        if (record === null) {
          throw preparationStorageFailure(request, 'Corrupt', 'submission-prepare', 'submission_record_missing');
        }
        try {
          validateHostRecord(record, request.binding);
        } catch {
          throw preparationStorageFailure(request, 'Corrupt', 'submission-prepare', 'submission_result_invalid');
        }
        return record;
      } finally {
        try {
          await db.exec('ROLLBACK');
        } catch { /* Original read-only Transaction drop ignores rollback failure. */
          /* Original read-only Transaction drop ignores rollback failure. */
        }
      }
    } finally {
      await guard.close();
    }
  }, () => new Error('Unavailable'));
}
/** Prepares a submission in a transaction of the package that provides the conversation's
 * kind, or finds it prepared: the package settles the receipt of the request in Core's
 * records through the `core.agent-sessions` participant, and Core then reads its record. */
async function prepareWithEpoch(store: AppStore, models: AgentModelResolver, request: PrepareRequest, expectedEpoch: string | null): Promise<readonly [SubmissionRecord, PreparedReceipt]> {
  if (isNilUuid(request.conversationId) || isNilUuid(request.requestId) || Buffer.byteLength(request.text) > 1048576) {
    throw new Error('InvalidInput');
  }
  const { kind, providers } = await requirePreparation(store, request);
  if (!store.sharedAgentConnection().logged()) {
    // A database without the managed log cannot settle a receipt.
    if (expectedEpoch !== null)
      throw new Error('Unavailable');
    throw storageError(unmanaged(request.requestId));
  }
  const stated = preparationOf(request, expectedEpoch);
  // A submission that is prepared already needs no model.
  const settled = await askPreparation(store, request, () => providers.lookup(kind, stated));
  // Found by its receipt, the submission is replayed; prepared by the package, it is not, unless the package found it so.
  if (settled.receipt) {
    return [await readPrepared(store, request), settledReceipt(request, settled, true)];
  }
  let identity: ModelIdentity;
  let reasoningEffort: string | null;
  let serviceTier: string | null;
  {
    // Original drop(model): only immutable preparation facts leave this scope. No transport is started here.
    let model;
    try {
      model = await models.prepare(AgentHost.Reading, request.model === null ? null : toAgentModelSelection(request.model));
    } catch {
      throw new Error('ModelUnavailable');
    }
    identity = model.identity();
    reasoningEffort = model.reasoningEffort();
    serviceTier = model.serviceTier();
  }
  const host = await owned(() => hostFacts(store, request, [identity, reasoningEffort, serviceTier]), () => new Error('Unavailable'));
  const prepared = await askPreparation(store, request, () => providers.prepare(kind, { ...stated, host }));
  return [await readPrepared(store, request), settledReceipt(request, prepared, prepared.replayed === true)];
}
/** Asks the package that provides a kind to confirm a scope: the conversation's binding
 * and the resource, and with a submission the scope claimed for it. Core asks before it
 * takes its own connection, because the operation takes the connection for its own
 * transaction. */
export async function confirmScope(store: AppStore, bound: {
  readonly conversationId: string;
  readonly binding: ConversationBinding;
}, submission: {
  readonly requestId: string;
  readonly scope: Scope;
} | null): Promise<void> {
  const resource = bound.binding.resourceId;
  // The conversation must be bound to the resource under the kind it names.
  if (await boundKind(store, bound.conversationId, resource) !== bound.binding.kind) {
    throw new Error('Unavailable');
  }
  await askScope(store, bound.binding.kind, bound.conversationId, resource, submission);
}
/** The same without naming the kind: the conversation is bound to the resource under exactly
 * one kind, and the provider of that kind is asked. Answers that kind. A conversation not
 * bound to the resource is not in a scope. */
export async function confirmBoundKind(store: AppStore, bound: {
  readonly conversationId: string;
  readonly resourceId: string;
}, submission: {
  readonly requestId: string;
  readonly scope: Scope;
} | null): Promise<string> {
  const kind = await boundKind(store, bound.conversationId, bound.resourceId);
  await askScope(store, kind, bound.conversationId, bound.resourceId, submission);
  return kind;
}
/** Asks the provider of the kind whether work Core already admitted on a resource may
 * continue on it. No conversation is named: the work outlives the conversation that
 * asked for it. A nil resource is not asked about; the operation's own validation
 * refuses it. A kind that no selected package provides cannot carry work. */
export async function confirmAdmitted(store: AppStore, resourceKind: string, resource: string): Promise<void> {
  if (isNilUuid(resource))
    return;
  const providers = store.sessionKinds();
  if (providers === null || providers.provider(resourceKind) === null) {
    throw new Error('Unavailable');
  }
  try {
    await providers.check(resourceKind, {
      conversationId: null,
      resourceId: resource,
      submission: null,
      admitted: true,
    });
  } catch (cause) {
    throw new Error(cause instanceof SessionKindFailure && cause.kind === 'unbound' ? 'Unbound' : 'Unavailable');
  }
}
/** The one kind the conversation is bound to the resource under: none is `Unbound`; several, or a binding that cannot be read, is `Unavailable`. */
async function boundKind(store: AppStore, conversation: string, resource: string): Promise<string> {
  let kinds: readonly string[];
  try {
    kinds = await bindingKinds(store, conversation, resource);
  } catch {
    throw new Error('Unavailable');
  }
  if (kinds.length === 0)
    throw new Error('Unbound');
  if (kinds.length !== 1)
    throw new Error('Unavailable');
  return kinds[0]!;
}

async function askScope(store: AppStore, kind: string, conversation: string, resource: string, submission: {
  readonly requestId: string;
  readonly scope: Scope;
} | null): Promise<void> {
  const providers = store.sessionKinds();
  if (providers === null || providers.provider(kind) === null) {
    throw new Error('Unavailable');
  }
  try {
    await providers.check(kind, {
      conversationId: conversation,
      resourceId: resource,
      submission,
    });
  } catch (cause) {
    throw new Error(cause instanceof SessionKindFailure && cause.kind === 'unbound' ? 'Unbound' : 'Unavailable');
  }
}
/** What Core itself requires of a scope, in the caller's transaction: the conversation
 * is active and bound to the resource. What the resource is, and whether it is still
 * usable, is the providing package's decision (`confirmScope`). */
export async function checkBound(db: Connection, conversation: string, resource: string): Promise<void> {
  let allowed;
  try {
    allowed = (await db.get("select exists(select 1 from agent_conversation_bindings b\
             join agent_conversations c on c.id=b.conversation_id\
             where b.conversation_id=?1 and b.resource_id=?2\
             and c.archived=0) as allowed", [conversation, resource]))?.allowed;
  } catch {
    throw new Error('Unavailable');
  }
  if (!Boolean(allowed))
    throw new Error('Unbound');
}
/** The host's own validation of a saved record, before a turn runs over it: its skill application and the profile snapshot frozen for the binding. */
export function validateHostRecord(record: SubmissionRecord, binding: {
  readonly kind: string;
  readonly resourceId: string;
}): void {
  try {
    skillApplication.validate(record.input);
    profileSnapshot.validate(record.input, ProfileKind.Reading, binding.kind + ':' + binding.resourceId);
  } catch {
    throw new Error('Unavailable');
  }
}

export async function restore(store: AppStore, receipt: Receipt): Promise<SubmissionRecord> {
  if (isNilUuid(receipt.conversationId) || isNilUuid(receipt.requestId)) {
    throw new Error('InvalidInput');
  }
  return owned(async () => {
    // The package that provides the kind owns the scope: the binding, the resource and the scope the submission was saved under.
    await confirmScope(store, receipt, { requestId: receipt.requestId, scope: receipt.scope });
    let guard;
    try {
      guard = await store.connection();
    } catch {
      throw new Error('Unavailable');
    }
    const db = guard.raw;
    try {
      try {
        await db.exec('BEGIN DEFERRED');
      } catch {
        throw new Error('Unavailable');
      }
      try {
        await checkBound(db, receipt.conversationId, receipt.binding.resourceId);
        let record;
        try {
          record = await read(db, receipt.conversationId, receipt.requestId);
        } catch (cause) {
          throw submissionError(cause);
        }
        if (record === null)
          throw new Error('Unavailable');
        validateHostRecord(record, receipt.binding);
        return record;
      } finally {
        try {
          await db.exec('ROLLBACK');
        } catch { /* Original read-only Transaction drop ignores rollback failure. */
          /* Original read-only Transaction drop ignores rollback failure. */
        }
      }
    } finally {
      await guard.close();
    }
  }, () => new Error('Unavailable'));
}

export function previewError(cause: unknown): Error {
  const kind = typeof cause === 'string' ? cause : cause !== null && typeof cause === 'object' && 'kind' in cause ? String(cause.kind) : '';
  return new Error(kind === 'InvalidInput' || kind === 'invalidInput' ? 'InvalidInput' : kind === 'Conflict' || kind === 'conflict' ? 'Conflict' : kind === 'Budget' || kind === 'budget' ? 'Budget' : 'Unavailable');
}

export function submissionError(cause: unknown): Error {
  const kind = cause !== null && typeof cause === 'object' && 'kind' in cause ? String(cause.kind) : '';
  return new Error(kind === 'InvalidInput' ? 'InvalidInput' : kind === 'Conflict' ? 'Conflict' : 'Unavailable');
}
