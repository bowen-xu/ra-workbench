// Replay immutable preparation proof before credentials or source materialization.
import { WorkspaceSubmissionError, WorkspaceSubmissionService, type WorkspaceSubmissionRequest, type FrozenWorkspaceModel, type PreparedWorkspaceSubmission } from '../workspace-submission.mts';
import type { AgentModelResolver, PreparedAgentModel } from '../model.mts';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { SubmissionError } from '@research-assistant/agent-core/submission';
import { ModelIdentitySerde } from '@research-assistant/agent-core/protocol';
import { WorkspacePrepareIntent } from '../../data-interface/sql-immediate/workspace-prepare/types.mts';
import type { WorkspacePrepareStatus } from '../../data-interface/sql-immediate/workspace-prepare/types.mts';
import { SqlImmediateDiagnostic, SqlImmediateFailure } from '../../data-interface/sql-immediate/types.mts';
import { decodeJsonValue, encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { PrepareRequest } from '../workspace-submission-commands.mts';
import { PrepareRequestSerde } from '../workspace-submission-commands.mts';
import { materializationError } from '../../data-interface/sql-immediate/workspace-prepare/mutation.mts';
import type { SqlFailureKind } from '../../data-interface/sql-immediate/types.mts';
import { PluginDataError, PluginDeclaredError } from '../../plugin-data/errors.mts';
import { isJsonObject } from '@research-assistant/agent-core/primitives';
import { InstructionReadError } from '../instructions.mts';
import { ConfigReadError, readUserLayer } from '../config.mts';
import { blockOwner } from '../kind-submission.mts';
import { identity as identityOf } from '../../data-interface/sql-immediate/workspace-prepare/types.mts';
import { freezeApplication } from '../skills/injection.mts';
import { read as readSubmissionRecord } from '../repository/submissions.mts';
import { validateScope } from '../workspace-submission.mts';
import type { ReceiptIdentity } from '../../data-interface/sql-immediate/types.mts';
import { labelIdentity, observePreparationLabels } from '../context-session/label-questions.mts';
import { observeInventory } from '../context-session/inventory-questions.mts';
import { observeOwnership } from '../context-session/ownership-questions.mts';
import { ResourceSerde } from '../context-session/sources/contracts.mts';
import { supportsNoteAccess } from '../context-session/group-scope.mts';
import type { SessionKindProvider } from '../session-kinds.mts';
import { workspaceSessionKind } from '../workspace-scope.mts';

type Service = WorkspaceSubmissionService;

export function wireRequest(request: WorkspaceSubmissionRequest): PrepareRequest {
  return {
    conversationId: request.conversationId,
    requestId: request.requestId,
    text: request.text,
    userInput: structuredClone(request.userInput),
    context: structuredClone(request.context),
    resources: structuredClone(request.resources),
    retrieval: structuredClone(request.retrieval),
    model: request.model === null ? null : {
      provider_id: request.model.providerId,
      model_id: request.model.modelId,
      reasoning_effort: request.model.reasoningEffort,
      service_tier: request.model.serviceTier,
    },
    sessionConfig: request.sessionConfig === null ? null : {
      maxBytes: request.sessionConfig.max_bytes,
      fallbackFilenames: structuredClone(request.sessionConfig.fallback_filenames),
    },
    turnConfig: request.turnConfig === null ? null : {
      maxBytes: request.turnConfig.max_bytes,
      fallbackFilenames: structuredClone(request.turnConfig.fallback_filenames),
    },
  };
}

export async function preparePreview(self: WorkspaceSubmissionService, models: AgentModelResolver, request: WorkspaceSubmissionRequest, compactRevision: bigint | null) {
  return (await prepareOwned(self, models, request, compactRevision))[0];
}

export async function readPrepareStatus(self: WorkspaceSubmissionService, intent: WorkspacePrepareIntent): Promise<WorkspacePrepareStatus> {
  const operation = intent.operation();
  const database = self.store.sharedAgentConnection();
  try {
    return await self.workerRetention().spawn(() => database.workspacePrepareStatus(intent));
  } catch (cause) {
    if (cause instanceof SqlImmediateFailure)
      throw cause;
    throw workerFailure(operation, false);
  }
}
/** The kind has no package that prepares it, and Core keeps no static writing prepare
 * (plan 5.18, fourth step, seventh slice): the preparation is unavailable. */
function unprepared(intent: WorkspacePrepareIntent): WorkspaceSubmissionError {
  return WorkspaceSubmissionError.fromSqlImmediate(materializationError(intent, undefined, new WorkspaceSubmissionError('Unavailable')));
}
/** A configuration directory Core cannot read, as the instruction layer's failure: the
 * read's own reason, or a document that is not a valid instruction source. */
function configRefusal(cause: ConfigReadError): InstructionReadError {
  return cause.kind === 'Read' && cause.original !== undefined ? cause.original : new InstructionReadError('InvalidScope');
}
/** A failure of Core's own steps of the routed preparation — the configuration directory's
 * user layer and application skills, the statement of the request, the record read back —
 * as the materialization classified the same failure inside it: the preparation's own
 * error as it was, a submission the request cannot carry as `Input`, an instruction source
 * as `Instructions`; anything else leaves the preparation unavailable, as a worker that
 * failed before anything was written did. */
function ownFailure(intent: WorkspacePrepareIntent, cause: unknown): WorkspaceSubmissionError {
  if (cause instanceof SqlImmediateFailure) {
    return WorkspaceSubmissionError.fromSqlImmediate(cause);
  }
  const classified = cause instanceof WorkspaceSubmissionError ? cause : cause instanceof SubmissionError ? new WorkspaceSubmissionError('Input', cause)
    : cause instanceof InstructionReadError ? new WorkspaceSubmissionError('Instructions', cause) : new WorkspaceSubmissionError('Unavailable');
  return WorkspaceSubmissionError.fromSqlImmediate(materializationError(intent, undefined, classified));
}
/** The failure of the preparation a package performs, as the preparation's failure. The
 * class is the one the package declared — the class Core's own transaction gave the same
 * refusal when it materialized the submission itself: a scope the package does not confirm
 * and a request it refuses are `Invalid`, a changed record `Conflict`, corrupt records
 * `Corrupt`, anything else `Unavailable` — and the phase and the cause are the ones the
 * package reports, with the epoch and the fence of its transaction and, for a failure of
 * the SQL layer, the codes SQLite gave as the package read them from Core's participant.
 * A field Core cannot read as one of these is not kept. A failure of the plugin machinery
 * around the operation is `Unknown` when its outcome is not known and `Unavailable`
 * otherwise; anything else is `Unknown`, as a worker that failed while writing was. */
export function packageFailure(operation: string, cause: unknown): SqlImmediateFailure {
  const own = (kind: SqlFailureKind, reason: string) => new SqlImmediateFailure(kind, SqlImmediateDiagnostic.forOperation(operation, undefined, 'workspace-prepare-materialize', reason));
  if (cause instanceof PluginDeclaredError) {
    if (cause.code === 'unbound')
      return own('Invalid', 'workspace_binding_unavailable');
    if (cause.code === 'invalid_input')
      return own('Invalid', 'workspace_input_invalid');
    const details = isJsonObject(cause.details) ? cause.details : {};
    const text = (field: string): string | undefined => typeof details[field] === 'string' ? details[field] as string : undefined;
    const epoch = text('epoch'), fence = text('sqlFence');
    const kind = cause.code === 'corrupt' ? 'Corrupt' : cause.code === 'conflict' ? 'Conflict' : cause.code === 'invalid' ? 'Invalid' : 'Unavailable';
    const detail = new SqlImmediateDiagnostic(operation, epoch !== undefined && UUID.test(epoch) ? epoch : null, fence !== undefined && /^[0-9]+$/u.test(fence) ? fence : null, text('phase') ?? 'workspace-prepare-materialize', text('safeCause') ?? 'workspace_preparation_unavailable');
    const sqliteCode = text('sqliteCode');
    if (sqliteCode !== undefined && /^(?:[A-Z][A-Za-z]*|SQLITE_[A-Z_]+)$/u.test(sqliteCode)) {
      detail.sqliteCode = sqliteCode;
    }
    const extended = details.sqliteExtendedCode;
    if (typeof extended === 'number' && Number.isInteger(extended) && extended >= -2147483648 && extended <= 2147483647) {
      detail.sqliteExtendedCode = extended;
    }
    return new SqlImmediateFailure(kind, detail);
  }
  const unknown = !(cause instanceof PluginDataError) || cause.outcome === 'unknown';
  return new SqlImmediateFailure(unknown ? 'Unknown' : 'Unavailable', SqlImmediateDiagnostic.forOperation(operation, undefined, 'workspace-prepare-package', unknown ? 'plugin_operation_outcome_unknown' : 'plugin_operation_unavailable'));
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
/** Asks the package for one step of the preparation through the retained workers. Its
 * refusal is the preparation's failure; a corrupt record blocks the data owner, as Core's
 * own SQL operations do when they find their records corrupt. */
async function askPackage(self: WorkspaceSubmissionService, operation: string, ask: () => Promise<unknown>): Promise<void> {
  try {
    await self.workerRetention().spawn(ask);
  } catch (cause) {
    const failure = packageFailure(operation, cause);
    if (failure.kind === 'Corrupt')
      await blockOwner(self.store);
    throw WorkspaceSubmissionError.fromSqlImmediate(failure);
  }
}
/** Core's record of the preparation the package settled, read in Core's own connection:
 * the record is there and its context is the request's workspace, as the static
 * transaction checked what it had written. */
async function preparedRecord(self: WorkspaceSubmissionService, intent: WorkspacePrepareIntent): Promise<SubmissionRecord> {
  const operation = intent.operation();
  let guard;
  try {
    guard = await self.store.connection();
  } catch {
    throw ownFailure(intent, undefined);
  }
  try {
    let saved: Awaited<ReturnType<typeof readSubmissionRecord>>;
    try {
      saved = await readSubmissionRecord(guard.raw, intent.conversation(), operation);
    } catch (cause) {
      throw ownFailure(intent, cause instanceof SubmissionError ? new WorkspaceSubmissionError('Input', cause) : new WorkspaceSubmissionError('Unavailable'));
    }
    if (saved === null) {
      throw WorkspaceSubmissionError.fromSqlImmediate(new SqlImmediateFailure('Corrupt', SqlImmediateDiagnostic.forOperation(operation, undefined, 'workspace-prepare-record', 'submission_record_missing')));
    }
    try {
      validateScope(saved as SubmissionRecord, intent.workspaceResource());
    } catch {
      throw WorkspaceSubmissionError.fromSqlImmediate(new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(operation, undefined, 'workspace-prepare-scope', 'workspace_context_scope_invalid')));
    }
    return saved as SubmissionRecord;
  } finally {
    await guard.close();
  }
}
/** What Core states to the package for a preparation besides the host's part of the record:
 * the conversation and the request, the identity of the receipt Core computed, the request
 * as the wire carries it, the user layer of the configuration directory, and what the purpose
 * of the preparation states. */
export type Stated = {
  readonly [field: string]: unknown;
};
/** Core's own statement of a preparation a package prepares: read in Core's own steps before
 * the package is asked, for the ordinary submission and for the two families of the queue
 * alike. A directory that cannot be read, or a document that does not decode, is the
 * instruction layer's failure, and a request the wire cannot carry the request's own, as both
 * were inside the materialization; `own` states the failure for the preparation's family. The
 * user layer rides the statement as `{origin, instructions}`, the two fields of the layer the
 * instruction materialization resolves. */
export async function statedPreparation(self: WorkspaceSubmissionService, stated: {
  readonly conversation: string;
  readonly request: string;
  readonly receipt: ReceiptIdentity;
  readonly value: WorkspaceSubmissionRequest;
  readonly purpose: Readonly<Record<string, string | null>>;
}, own: (cause: unknown) => unknown): Promise<Stated> {
  let userLayer: Awaited<ReturnType<typeof readUserLayer>>;
  try {
    userLayer = await readUserLayer(self.store.agentConfigurationDirectory());
  } catch (cause) {
    throw own(cause instanceof ConfigReadError ? configRefusal(cause) : cause);
  }
  try {
    return {
      conversationId: stated.conversation,
      requestId: stated.request,
      receipt: {
        kind: stated.receipt.kind,
        version: stated.receipt.version,
        fingerprint: Buffer.from(stated.receipt.fingerprint).toString('hex'),
      },
      expectedEpoch: null,
      request: decodeJsonValue(PrepareRequestSerde.encode(wireRequest(stated.value))) as unknown,
      userLayer: userLayer === null ? null : decodeJsonValue(encodeJsonValue({ origin: userLayer.origin, instructions: userLayer.instructions } as never)),
      ...stated.purpose,
    };
  } catch {
    throw own(new WorkspaceSubmissionError('Input', new SubmissionError('InvalidInput')));
  }
}
/** The host's part of the record a package prepares: the frozen application facts — the
 * application skills and their prompts, the user input, the text and the prepared model — with
 * the parts the package materializes empty. A directory whose application skills cannot be
 * frozen leaves the preparation unavailable, as it did inside the materialization. */
export async function hostFacts(self: Service, request: WorkspaceSubmissionRequest, model: PreparedAgentModel, own: (cause: unknown) => unknown): Promise<unknown> {
  let applicationSkills: unknown;
  try {
    applicationSkills = await freezeApplication(self.store.agentConfigurationDirectory(), request.text, structuredClone(request.userInput));
  } catch (cause) {
    throw own(cause);
  }
  return decodeJsonValue(encodeJsonValue({
    remoteCompactionV2: null,
    userInput: request.userInput,
    skillInstructions: (applicationSkills as {
      skillInstructions?: unknown;
    }).skillInstructions ?? [],
    text: request.text,
    model: structuredClone(model.identity()),
    reasoningEffort: model.reasoningEffort(),
    serviceTier: model.serviceTier(),
    context: [],
    instructions: [],
    instructionConfigs: [],
    skills: (applicationSkills as {
      skills?: unknown;
    }).skills ?? [],
  } as never));
}

export async function preparePackage(self: Service, stated: Stated, host: unknown, provider: SessionKindProvider): Promise<unknown> {
  const request = PrepareRequestSerde.decode(encodeJsonValue(stated.request as never));
  const kinds = self.store.sessionKinds()!;
  const sources = self.store.contextSourceProviders();
  const external = request.resources.filter(resource => sources?.provider(resource.kind)?.packageKey !== provider.packageKey);
  const labels = await observePreparationLabels(self.store, external);
  const inventories = await observeInventory(self.store, external.filter(supportsNoteAccess));
  const extraNoteIds: string[] = [];
  for (const item of request.userInput) {
    if (item.type === 'mention' && item.target.kind === 'file' && item.target.sourceId.startsWith('context:')) {
      try {
        const decoded = ResourceSerde.decode(Buffer.from(item.target.sourceId.slice(8)));
        if (decoded.kind === 'note')
          extraNoteIds.push(decoded.resourceId);
      } catch { }
    }
  }
  const ownership = await observeOwnership(self.store, external, extraNoteIds);
  return kinds.prepare(provider.kind, { ...stated, host } as never, {
    resourceId: request.context.resourceId,
    selections: request.resources.map(labelIdentity),
    labels,
    inventories,
    origins: new Map(),
    ownership,
  });
}

export function workerFailure(operation: string, writing: boolean) {
  const detail = SqlImmediateDiagnostic.forOperation(operation, undefined, 'workspace-prepare-worker', 'worker_join_failed');
  return new SqlImmediateFailure(writing ? 'Unknown' : 'Unavailable', detail);
}

function modelMatches(model: PreparedAgentModel, record: SubmissionRecord) {
  return Buffer.from(ModelIdentitySerde.encode(model.identity())).equals(Buffer.from(ModelIdentitySerde.encode(record.input.model))) && model.reasoningEffort() === record.input.reasoningEffort && model.serviceTier() === record.input.serviceTier;
}

export async function prepareOwned(self: WorkspaceSubmissionService, models: AgentModelResolver, request: WorkspaceSubmissionRequest, compactRevision: bigint | null): Promise<[SubmissionRecord, PreparedAgentModel | null]> {
  if (request.retrieval !== null) {
    try {
      request.retrieval.validate();
    } catch {
      throw new WorkspaceSubmissionError('Input', new SubmissionError('InvalidInput'));
    }
  }
  const intent = new WorkspacePrepareIntent(wireRequest(request), compactRevision);
  const operation = intent.operation();
  const database = self.store.sharedAgentConnection();
  let replay;
  try {
    replay = await self.workerRetention().spawn(() => database.replayWorkspacePrepare(intent));
  } catch (cause) {
    throw WorkspaceSubmissionError.fromSqlImmediate(cause instanceof SqlImmediateFailure ? cause : workerFailure(operation, false));
  }
  if (replay !== null && replay !== undefined)
    return [replay, null];
  let model: PreparedAgentModel;
  try {
    model = await models.prepareRetained('Writing', request.model, self.workerRetention());
  } catch (cause) {
    throw new WorkspaceSubmissionError('Model', cause);
  }
  // A kind a package prepares is prepared in the package's own transaction (plan 5.18, fourth step, seventh slice): the frozen application facts and the user layer of the resolution chain ride the preparation payload, the package materializes the parts of its own kind and settles the receipt of the request through the participant — with the same identity bytes the static path computed — and Core then reads the record it keeps. Every refusal on the way is the preparation's own failure (`WorkspaceSubmissionError`), as each was when Core materialized the submission itself.
  const sessionKind = workspaceSessionKind(self.store);
  const provider = self.store.sessionKinds()?.provider(sessionKind) ?? null;
  if (provider !== null && provider.prepare !== undefined) {
    // Core's own statement of the request, then the package's two steps: whether its records already hold the settled preparation, and the preparation itself with the host's part of the record. Core's own replay answered first, so the package's answer to the first step is not read again here: its second step repeats the lookup inside its own transaction, which is the one that settles a replay.
    const own = (cause: unknown): WorkspaceSubmissionError => ownFailure(intent, cause);
    const stated = await statedPreparation(self, {
      conversation: intent.conversation(),
      request: intent.operation(),
      receipt: identityOf(intent),
      value: request,
      purpose: { compactRevision: intent.compactRevision === null ? null : intent.compactRevision.toString() },
    }, own);
    await askPackage(self, operation, () => self.store.sessionKinds()!.lookup(sessionKind, stated as never));
    const host = await hostFacts(self, request, model, own);
    await askPackage(self, operation, () => preparePackage(self, stated, host, provider));
    const record = await self.workerRetention().spawn(() => preparedRecord(self, intent)) as SubmissionRecord;
    return [record, modelMatches(model, record) ? model : null];
  }
  throw unprepared(intent);
}

export async function modelForRecord(self: WorkspaceSubmissionService, models: AgentModelResolver, record: SubmissionRecord) {
  let model: PreparedAgentModel;
  try {
    model = await models.prepareRetained('Writing', {
      providerId: record.input.model.providerId,
      modelId: record.input.model.modelId,
      reasoningEffort: record.input.reasoningEffort,
      serviceTier: record.input.serviceTier,
    }, self.workerRetention());
  } catch (cause) {
    throw new WorkspaceSubmissionError('Model', cause);
  }
  if (!modelMatches(model, record)) {
    throw new WorkspaceSubmissionError('Input', new SubmissionError('Conflict'));
  }
  return model;
}
