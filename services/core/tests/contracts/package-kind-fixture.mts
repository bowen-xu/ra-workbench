/** A kind of submission a package provides, as Core's tests stand in for the package that
 * provides it (plan 5.18, fourth step). Core's checks cannot run that package, so this
 * stand-in declares the kind the way the package does, with a preamble of its own, and
 * answers its scope check the way the package's operation does: the resource is one the
 * package has, and — with a conversation, or with work Core admits to — it is still
 * usable. Core's own transaction checks the binding and its own records. The operations themselves are exercised with the package, in the package's
 * own repository. The test-only store constructor installs it, as it installs the test
 * sources. */
import {createHash} from 'node:crypto';
import {decodeJsonValue, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {SubmissionInputSerde, type ContextText} from '@research-assistant/agent-core/submission';
import {PluginDeclaredError} from '../../src/plugin-data/errors.mts';
import {ParticipantError, createDefaultParticipantRegistry, type ParticipantContext, type PluginParticipantRegistry} from '../../src/plugin-data/participants/index.mts';
import {SqlImmediateFailure} from '../../src/data-interface/sql-immediate/types.mts';
import {materializationError} from '../../src/data-interface/sql-immediate/workspace-prepare/mutation.mts';
import type {WorkspacePrepareIntent} from '../../src/data-interface/sql-immediate/workspace-prepare/types.mts';
import {Flow} from '../../src/ai/structured-resource-validation/flow.mts';
import {SessionKindProviders, type SessionAdmittedTarget, type SessionBindingTarget, type SessionKindRunner, type SessionScopeCheck} from '../../src/agent/session-kinds.mts';
import {materializeSubmissionWithContext, type FrozenWorkspaceModel, type WorkspaceSubmissionRequest} from '../../src/agent/workspace-submission.mts';
import {RetrievalSelection} from '../../src/agent/retrieval-context.mts';
import {PrepareRequestSerde} from '../../src/agent/workspace-submission-commands.mts';
import type {Connection} from '../../src/storage/connection.mts';
import type {AppStore} from '../../src/storage/index.mts';
import type {ConfirmedWorkspace} from '../../src/agent/repository/execution-workspaces.mts';
import type {Bound} from '../../src/agent/workspace-scope.mts';

/** The kind the package declares, as a conversation binding stores it. */
export const KIND = 'workspace';
const PACKAGE = 'c'.repeat(64), CHECK = 'confirm_scope', PREPARE = 'prepare_workspace_submission', LOOKUP = 'lookup_workspace_preparation';
const PARTICIPANT = 'core.agent-sessions';

export async function seedWorkspace(db: Connection, id: string, status = 'active'): Promise<void> {
  await db.exec("create table if not exists sample_workspaces(id text primary key, status text not null default 'active')");
  await db.run('insert or replace into sample_workspaces(id, status) values(?1, ?2)', [id, status]);
}

export async function archiveWorkspace(db: Connection, id: string): Promise<void> {
  await db.exec("create table if not exists sample_workspaces(id text primary key, status text not null default 'active')");
  await db.run("update sample_workspaces set status='archived' where id=?1", [id]);
}

/** The scope of a session as the package confirms it: the resource is one the package has, and
 * a conversation's session — or work Core already admitted — needs it to be usable. */
async function confirm(db: Connection, check: SessionScopeCheck | SessionBindingTarget | SessionAdmittedTarget): Promise<void> {
  let row;
  try {
    const hasSample = await db.get("select exists(select 1 from sqlite_master where type='table' and name='sample_workspaces') as present");
    if (Boolean(hasSample?.present)) row = await db.get('select status from sample_workspaces where id=?1', [check.resourceId]);
  } catch {throw 'unavailable';}
  if (row === undefined) throw 'unbound';
  if ((check.conversationId !== null || 'admitted' in check) && row.status !== 'active') throw 'unbound';
}

/** The kind provided to a store by `run`, the way the application composes it: the check
 * always; the preparation and its lookup only when the injected runner handles them. */
export function kindsWith(run: SessionKindRunner, prepared = false): SessionKindProviders {
  return SessionKindProviders.new([{pluginId: 'sample-host', packageKey: PACKAGE,
    submissionKinds: [{kind: KIND, instructions: 'Synthetic assistant of a kind a package provides.\n\n', check: {operation: CHECK, capability: 'scope.sessions'},
      ...(prepared ? {prepare: {operation: {name: PREPARE, capability: 'scope.sessions'}, lookup: {name: LOOKUP, capability: 'scope.sessions'}}} : {})}]}], run).providers!;
}

/** The kind with this stand-in as its provider, over any read of a connection: a store's, or
 * the connection of a catalog a fixture composes without a store. Every check Core asks is handed
 * to `asked` before it is answered. A connection alone cannot carry the preparation's
 * transaction, so this provider declares the check only. */
export function kindsReading(read: <T>(operation: (db: Connection) => Promise<T>) => Promise<T>, asked: (payload: unknown) => void = () => undefined): SessionKindProviders {
  return kindsWith(async call => {
    if (call.operation !== CHECK) throw new Error('not asked');
    asked(call.payload);
    return read(async db => {
      try {await confirm(db, call.payload as unknown as SessionScopeCheck | SessionBindingTarget | SessionAdmittedTarget);} catch (code) {throw new PluginDeclaredError(String(code), 'the scope is not confirmed', {});}
      return null;
    });
  });
}

/** The stand-in's read of a store: the operation has the transaction a package's operation has. */
function storeRead(store: AppStore): <T>(operation: (db: Connection) => Promise<T>) => Promise<T> {
  return operation => store.connection().then(async guard => {
    try {const db = guard.raw; await db.exec('BEGIN DEFERRED'); try {return await operation(db);} finally {await db.exec('ROLLBACK').catch(() => undefined);}} finally {await guard.close();}
  });
}

/** The kind with this stand-in as its provider, for one store: the check over the store's
 * read, the preparation and its lookup over the participants. */
export function scopeKinds(store: AppStore, asked?: (payload: unknown) => void): SessionKindProviders {return preparationKinds(store, asked);}

/** A store whose kind is provided by the stand-in. */
export const withScope = (store: AppStore): AppStore => store.withSessionKinds(scopeKinds(store));

type JsonValue0 = Record<string, unknown> | string | number | boolean | null;
const isObject = (value: unknown): value is {[key: string]: JsonValue0} => value !== null && typeof value === 'object' && !Array.isArray(value);

/** What Core states for a preparation of the kind, as the package reads it: the receipt
 * identity Core computed, the request as the flow states it, and — when it asks for a
 * preparation — the host's frozen application facts, the revision a manual compaction is
 * prepared against, or the queue's part of a preparation of one of the queue's families. */
interface Stated {
  readonly conversationId: string;
  readonly requestId: string;
  readonly receipt: {readonly kind: string; readonly version: number; readonly fingerprint: string};
  readonly expectedEpoch: string | null;
  readonly request: {readonly conversationId: string; readonly requestId: string; readonly text: string;
    readonly context: {readonly resourceId: string; readonly files: readonly unknown[]};
    readonly resources: readonly unknown[]; readonly retrieval: {readonly traceId: string; readonly query: string} | null; readonly sessionConfig: JsonValue0; readonly turnConfig: JsonValue0};
  readonly host?: JsonValue0;
  readonly userLayer?: JsonValue0;
  readonly compactRevision?: string | null;
  readonly inputId?: string;
  readonly expectedQueueRevision?: string;
  readonly queueCommand?: string;
  readonly expectedRevision?: string;
  readonly previousRequestId?: string | null;
}

/** The record's step, as the package names it to Core's participant; the participant names its own steps after it. */
const RECORD = 'workspace-prepare';
const RECORD_CLASSES = new Set(['invalid', 'conflict', 'corrupt', 'unavailable']);
/** The names the writing preparation gives a refusal of its record's content where Core's
 * participant reports names of its own: the class stays, and the refusal is the
 * materialization's, with the cause the host's own materialization named for it. */
const RECORD_REFUSALS = new Map([['submission_input_invalid', 'workspace_input_invalid'], ['submission_context_invalid', 'workspace_input_invalid'], ['submission_mentions_invalid', 'workspace_input_invalid'],
  ['submission_empty', 'workspace_context_invalid'], ['submission_mentions_conflict', 'workspace_input_changed'], ['submission_conflict', 'workspace_input_changed']]);
/** A failure of the host's SQL layer as the package reports it back, in the participant's own
 * shape: the class is the declared code, with the fields the host's SQL operations report. */
function declared(failure: SqlImmediateFailure): PluginDeclaredError {
  const detail = failure.diagnostic();
  if (detail === undefined) throw failure;
  const kind = failure.kind === 'Invalid' || failure.kind === 'Domain' ? 'invalid' : failure.kind === 'Conflict' ? 'conflict' : failure.kind === 'Corrupt' ? 'corrupt' : 'unavailable';
  return new PluginDeclaredError(kind, 'the preparation was refused', {code: failure.code, phase: detail.phase, safeCause: detail.safeCause,
    epoch: detail.epoch, sqlFence: detail.sqlFence, sqliteCode: detail.sqliteCode, sqliteExtendedCode: detail.sqliteExtendedCode} as never);
}
/** A failure of Core's participant as the writing package's operation reports it: a
 * class-coded failure keeps its class, and one at the record's step is restated in the
 * preparation's own names, at the materialization's step or the grants' — unless the
 * preparation is one of the queue's families, which Core states for the family itself; a
 * conversation that is gone, or not this package's to read, is out of scope; anything else
 * about the records leaves the preparation unavailable. */
function refusal(cause: unknown, fence: {readonly epoch: string; readonly position: bigint} | undefined, queue = false): unknown {
  if (!(cause instanceof ParticipantError)) return cause;
  const details: Record<string, unknown> = isObject(cause.details) ? {...(cause.details as Record<string, unknown>)} : {};
  const own = (code: string, details_: object) => new PluginDeclaredError(code, cause.message, details_ as never);
  if (RECORD_CLASSES.has(cause.code)) {
    if (queue || details.phase !== RECORD) return own(cause.code, details);
    const named = RECORD_REFUSALS.get(String(details.safeCause));
    const phase = details.safeCause === 'submission_grants_unavailable' ? RECORD + '-grants' : RECORD + '-materialize';
    return own(cause.code, {...details, phase, ...(named === undefined ? {} : {safeCause: named})});
  }
  if (cause.code === 'invalid_input') return own(cause.code, details);
  if (cause.code === 'not_found' || cause.code === 'plugin_participant_scope_denied') return new PluginDeclaredError('unbound', 'the conversation is not this workspace\'s', {});
  return new PluginDeclaredError('unavailable', 'the records could not be settled', {phase: RECORD, safeCause: 'workspace_preparation_unavailable',
    ...(fence === undefined ? {} : {epoch: fence.epoch, sqlFence: fence.position.toString()})} as never);
}

/** One workspace preparation of the stand-in, in the transaction a package's operation has:
 * the old materialization of the host, answered over the real store and workspace, with
 * the record settled through the participants and the receipt recorded — the same behaviors
 * the host's own flow had, exercised through the routed path. Its refusals are declared as
 * the workspace package declares them: the class, the phase and the cause the host's own
 * materialization reported for the same refusal. */
async function prepareWorkspaceSubmission(db: Connection, context: ParticipantContext, store: AppStore, participants: PluginParticipantRegistry, stated: Stated): Promise<{readonly epoch: string; readonly sqlFence: string; readonly receipt: boolean}> {
  const request = stated.request, workspaceResource = request.context.resourceId;
  // Nothing is prepared again: the receipt of the request, then the record it settled.
  const settled = await participants.invoke(context, PARTICIPANT, 'lookupPreparation', {operationId: stated.requestId, family: stated.receipt.kind, version: stated.receipt.version, fingerprint: stated.receipt.fingerprint,
    conversationId: stated.conversationId, requestId: stated.requestId, expectedEpoch: stated.expectedEpoch, text: request.text, userInput: request.text === undefined ? [] : (stated.request as {userInput?: readonly unknown[]}).userInput ?? [], phase: 'workspace-prepare-replay', records: true} as never) as {readonly epoch: string; readonly sqlFence: string; readonly receipt: boolean; readonly record?: boolean; readonly orphaned?: boolean};
  const saved = await participants.invoke(context, PARTICIPANT, 'readSubmission', {conversationId: stated.conversationId, requestId: stated.requestId}) as {readonly turnId: string; readonly sources: readonly unknown[]; readonly images: readonly unknown[]} | null;
  if (settled.receipt === true) {
    if (saved === null || saved.sources.length === 0 && saved.images.length === 0) throw new PluginDeclaredError('corrupt', 'the record is gone', {safeCause: 'workspace_prepare_record_missing'});
    for (const source of saved.sources as readonly {anchor: unknown}[]) {
      const anchor = source.anchor;
      if (!isObject(anchor) || (anchor.workspaceId !== workspaceResource && anchor.resourceId !== workspaceResource)) throw new PluginDeclaredError('corrupt', 'the record is not this workspace\'s', {safeCause: 'workspace_prepare_result_invalid'});
    }
    return {...settled, receipt: true};
  }
  if (saved !== null || settled.record === true || settled.orphaned === true) throw new PluginDeclaredError('corrupt', 'the records hold a submission without its receipt', {safeCause: 'workspace_prepare_orphaned_data'});
  // The host's frozen facts, the model among them, and the old materialization over the
  // real store and workspace — the record parts the host carried before the routing.
  const host = stated.host === undefined || stated.host === null ? null : isObject(stated.host) ? stated.host : null;
  if (host === null) throw new PluginDeclaredError('unavailable', 'the preparation has no host facts', {safeCause: 'workspace_preparation_unavailable'});
  const model = host.model as {providerId: string; modelId: string; revision: string | null} | undefined;
  if (model === undefined) throw new PluginDeclaredError('unavailable', 'the preparation has no model', {safeCause: 'workspace_preparation_unavailable'});
  const payloadRetrieval = request.retrieval;
  const retrieval = payloadRetrieval === null || payloadRetrieval === undefined ? null : new RetrievalSelection(payloadRetrieval.traceId, payloadRetrieval.query);
  const workspaceRequest = {...request, model: null, userInput: (request as {userInput?: readonly unknown[]}).userInput ?? [], resources: request.resources ?? [], retrieval} as unknown as WorkspaceSubmissionRequest;
  const frozen: FrozenWorkspaceModel = {identity: {...model}, reasoningEffort: (host as {reasoningEffort?: string | null}).reasoningEffort ?? null, serviceTier: (host as {serviceTier?: string | null}).serviceTier ?? null};
  let input;
  try {input = await materializeSubmissionWithContext(db, store, workspaceRequest, frozen, null, {resource: workspaceResource});}
  catch (cause) {
    // The refusal as the host's own materialization classified it — the class, the materialization's phase and its cause, at this transaction's fence. Anything it did not classify is not the preparation's to declare.
    const refused = cause instanceof Flow && cause.kind === 'fail' ? cause.failure.error : cause;
    const command = {operation: () => stated.requestId} as unknown as WorkspacePrepareIntent;
    throw declared(materializationError(command, context.fence, refused));
  }
  if (input.context.length === 0) throw new PluginDeclaredError('invalid', 'the context is empty', {safeCause: 'workspace_context_invalid', phase: 'workspace-prepare-materialize'});
  const hostJson = JSON.parse(JSON.stringify({remoteCompactionV2: null, userInput: workspaceRequest.userInput, skillInstructions: [], text: workspaceRequest.text,
    model: frozen.identity, reasoningEffort: frozen.reasoningEffort, serviceTier: frozen.serviceTier, context: [], instructions: [], instructionConfigs: [], skills: []}));
  // The stated purpose, as the writing package relays it: the revision of a manual compaction, or the queue's part of a preparation of one of the queue's families — the family with the identity of the receipt Core computed, Core's frozen command of the request, the input it claims and the revisions it expects. The participant admits the queue's request before the record and books its records after it, as the host's own flow did around its materialization.
  const queue = stated.inputId === undefined ? null : {inputId: stated.inputId, expectedQueueRevision: stated.expectedQueueRevision, command: stated.queueCommand,
    ...(stated.expectedRevision === undefined ? {} : {expectedRevision: stated.expectedRevision, previousRequestId: stated.previousRequestId ?? null})};
  const purpose = queue === null ? (stated.compactRevision === undefined || stated.compactRevision === null ? {} : {compaction: {expectedRevision: stated.compactRevision}})
    : {family: stated.receipt.kind, version: stated.receipt.version, fingerprint: stated.receipt.fingerprint, queue};
  const inserted = await participants.invoke({...context, operationAccess: 'write'}, PARTICIPANT, 'insertSubmission', {conversationId: stated.conversationId, requestId: stated.requestId, host: hostJson,
    context: JSON.parse(JSON.stringify(input.context)), images: [],
    identity: {scope: 'writing', resourceId: workspaceResource, revision: contextIdentityRevision(input.context)}, phase: RECORD,
    instructions: JSON.parse(JSON.stringify(input.instructions)), instructionConfigs: JSON.parse(JSON.stringify(input.instructionConfigs)),
    skills: JSON.parse(JSON.stringify(input.skills)), skillInstructions: JSON.parse(JSON.stringify(input.skillInstructions)), ...purpose} as never) as {readonly turnId: string};
  void inserted;
  const receipt = await participants.invoke({...context, operationAccess: 'write'}, PARTICIPANT, 'recordReceipt', {operationId: stated.requestId, family: stated.receipt.kind, version: stated.receipt.version, fingerprint: stated.receipt.fingerprint, phase: 'workspace-prepare'}) as {readonly epoch: string; readonly sqlFence: string};
  return {...receipt, receipt: true};
}

/** The digest the record's identity names; the record itself stores the assembled context. */
function contextIdentityRevision(sources: readonly ContextText[]): string {
  const canonical = JSON.stringify(sources.map(source => JSON.parse(JSON.stringify({
    sourceId: source.sourceId, kind: source.kind, resourceId: source.resourceId, revision: source.revision,
    ...(source.anchor === null ? {} : {anchor: source.anchor}), ...(source.text === undefined ? {} : {text: source.text}),
  }))));
  return 'sha256:' + createHash('sha256').update(Buffer.from(canonical, 'utf8')).digest('hex');
}

/** The stand-in's operations for one store: the scope check, the preparation's lookup and
 * the preparation itself — each with the transaction a package's operation has. */
function preparationRunner(store: AppStore, read: <T>(operation: (db: Connection) => Promise<T>) => Promise<T>, asked: (payload: unknown) => void): SessionKindRunner {
  const participants = createDefaultParticipantRegistry();
  return async call => {
    if (call.operation !== CHECK && call.operation !== LOOKUP && call.operation !== PREPARE) throw new Error('not asked');
    if (call.operation === CHECK) {
      asked(call.payload);
      return read(async db => {
        try {await confirm(db, call.payload as unknown as SessionScopeCheck | SessionBindingTarget | SessionAdmittedTarget);} catch (code) {throw new PluginDeclaredError(String(code), 'the scope is not confirmed', {});}
        return null;
      });
    }
    const guard = await store.connection();
    try {
      const db = guard.raw, fence = guard.fence();
      const context: ParticipantContext = {pluginId: 'sample-host', packageKey: PACKAGE, operationAccess: call.operation === PREPARE ? 'write' : 'read', submissionKinds: [KIND], db, store, ...(fence === undefined ? {} : {fence})};
      const stated = call.payload as unknown as Stated;
      if (call.operation === LOOKUP) {
        await db.exec('BEGIN DEFERRED');
        try {asked(call.payload); return await participants.invoke(context, PARTICIPANT, 'lookupPreparation', {operationId: stated.requestId, family: stated.receipt.kind, version: stated.receipt.version, fingerprint: stated.receipt.fingerprint,
          conversationId: stated.conversationId, requestId: stated.requestId, expectedEpoch: stated.expectedEpoch, text: stated.request.text, userInput: (stated.request as {userInput?: readonly unknown[]}).userInput ?? [], phase: 'workspace-prepare-status', records: true} as never);}
        catch (cause) {throw refusal(cause, context.fence);} finally {await db.exec('ROLLBACK').catch(() => undefined);}
      }
      await db.exec('BEGIN IMMEDIATE');
      try {asked(call.payload); const settled = await prepareWorkspaceSubmission(db, context, store, participants, stated); await db.exec('COMMIT'); return settled;}
      catch (cause) {await db.exec('ROLLBACK'); throw refusal(cause, context.fence, stated.inputId !== undefined);}
    } finally {await guard.close();}
  };
}

/** The kind with this stand-in as its provider over one store, preparations included: the
 * routed `prepareOwned` asks this instead of preparing itself. */
export function preparationKinds(store: AppStore, asked: (payload: unknown) => void = () => undefined): SessionKindProviders {
  return SessionKindProviders.new([{pluginId: 'sample-host', packageKey: PACKAGE,
    submissionKinds: [{kind: KIND, instructions: 'Synthetic assistant of a kind a package provides.\n\n', check: {operation: CHECK, capability: 'scope.sessions'},
      prepare: {operation: {name: PREPARE, capability: 'scope.sessions'}, lookup: {name: LOOKUP, capability: 'scope.sessions'}}}]}],
    preparationRunner(store, storeRead(store), asked)).providers!;
}

/** A store whose kind — preparations included — is provided by the stand-in. */
export const withPreparation = (store: AppStore): AppStore => store.withSessionKinds(preparationKinds(store));

/** The scope a test supplies directly where it holds the connection itself and so cannot ask before a transaction: the resource, a binding or a receipt naming it, or the scope of an application as its repository states it. Core's transaction checks its own records, and that the scope names the binding's resource. */
type Named = Bound | {readonly workspaceResource: string};
export const confirmedScope = (of: string | Named): ConfirmedWorkspace => ({resource: typeof of === 'string' ? of : 'workspaceResource' in of ? of.workspaceResource : of.resource_id});
