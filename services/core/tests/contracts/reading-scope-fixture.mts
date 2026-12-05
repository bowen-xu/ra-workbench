/** The package that provides the reading kind, as Core's tests stand in for it while
 * part of the reading session still runs in Core (plan 5.18, third step, second and
 * third items). Core's checks cannot run that package, so this stand-in answers its
 * scope check, its preparation lookup and its preparation the way the package's
 * operations do: the same decisions over the same rows, settled through the same Core
 * participant. The sources come from the test's own reading source port, where the
 * package reads its own snapshot. The operations themselves are exercised with the
 * package, in the package's own repository. */
import {isDeepStrictEqual} from 'node:util';
import {isJsonObject} from '@research-assistant/agent-core/primitives';
import {decodeJsonValue, encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {SubmissionInputSerde, type SubmissionImageReference} from '@research-assistant/agent-core/submission';
import {PluginDeclaredError} from '../../src/plugin-data/errors.mts';
import {createDefaultParticipantRegistry, ParticipantError, type ParticipantContext, type PluginParticipantRegistry} from '../../src/plugin-data/participants/index.mts';
import {SessionKindProviders, type SessionBindingTarget, type SessionKindRunner, type SessionScopeCheck} from '../../src/agent/session-kinds.mts';
import {consumeIn, RetrievalScope, RetrievalSelection} from '../../src/agent/retrieval-context.mts';
import {isPaperContextError} from '../../src/agent/reading-context.mts';
import {Error as ReadingError, validateHostRecord} from '../../src/agent/reading-submission.mts';
import * as agentPreview from '../../src/ai/paper-context/agent-preview.mts';
import type {PaperContextPreview} from '../../src/ai/paper-reading-contracts.mts';
import type {DatabaseGuard} from '../../src/data-interface/database.mts';
import type {Connection} from '../../src/storage/connection.mts';
import type {AppStore} from '../../src/storage/index.mts';
import {SqliteConversationCatalog} from '../../src/agent/repository/index.mts';

/** The table of the kind's items, as the package reads it. */
const ITEMS = 'bibliographic_items';
const KIND = 'paper', PARTICIPANT = 'core.agent-sessions', PACKAGE = 'a'.repeat(64), SNAPSHOT = 'paper-context-snapshot';
const CODES = {invalid: 'DATA_SQL_INVALID', conflict: 'DATA_SQL_OPERATION_CONFLICT', corrupt: 'DATA_SQL_CORRUPT', unavailable: 'DATA_SQL_UNAVAILABLE'} as const;
const CAUSES = {invalid: 'invalid_input', conflict: 'conflict', unavailable: 'unavailable'} as const;

type Binding = {readonly kind: string; readonly resourceId: string};
type Conversation = {readonly archived: boolean; readonly bindings: readonly Binding[]};
type Source = {readonly kind: string; readonly resourceId: string; readonly sourceId: string; readonly anchor: JsonValue | string | null};
type Saved = {readonly turnId: string; readonly sources: readonly Source[]; readonly images: readonly {readonly sourceId: string; readonly contentSha256: string; readonly mediaType: string; readonly byteSize: string; readonly ordinal: number}[]};
/** What Core states for a request, as the package reads it: the binding, and the scope the package alone names the fields of. */
interface Stated {readonly conversationId: string; readonly requestId: string; readonly receipt: {readonly kind: string; readonly version: number; readonly fingerprint: string};
  readonly expectedEpoch: string | null; readonly request: {readonly binding: {readonly kind: string; readonly resourceId: string}; readonly scope: {readonly snapshotId: string; readonly contextHash: string;
    readonly retrieval?: {readonly traceId: string; readonly query: string} | null}; readonly text: string; readonly userInput: JsonValue}; readonly host?: JsonValue}
type Fence = {readonly epoch: string; readonly position: bigint};
type Settled = {readonly epoch: string; readonly sqlFence: string; readonly receipt: boolean};

/** What a package declares for a failure of a preparation's records: its SQL class and the fields Core's own operations report. */
const storage = (stated: Stated, fence: Fence | undefined, kind: keyof typeof CODES, phase: string, safeCause: string): PluginDeclaredError =>
  new PluginDeclaredError(kind, 'the preparation failed', {code: CODES[kind], operationId: stated.requestId, epoch: fence?.epoch ?? null, sqlFence: fence?.position.toString() ?? null, phase, safeCause, sqliteCode: null, sqliteExtendedCode: null});
const declared = (cause: unknown): PluginDeclaredError => cause instanceof ParticipantError ? new PluginDeclaredError(cause.code, cause.message, isJsonObject(cause.details) ? cause.details : {}) : new PluginDeclaredError('unavailable', 'the participant failed', {});
const previewFailure = (stated: Stated, fence: Fence | undefined, cause: unknown): PluginDeclaredError => {
  if (!isPaperContextError(cause)) throw cause;
  if (cause === 'corrupt') return storage(stated, fence, 'corrupt', 'paper-prepare', 'paper_prepare_snapshot_invalid');
  const kinds = {invalidInput: 'invalid', conflict: 'conflict', budget: 'invalid', unavailable: 'unavailable'} as const;
  return storage(stated, fence, kinds[cause], 'paper-prepare', 'paper_preparation_' + (cause === 'budget' ? 'budget' : kinds[cause]));
};

/** The conversation is active and bound to the item, and the item is still a usable host of a session. */
async function bound(db: Connection, participants: PluginParticipantRegistry, context: ParticipantContext, conversationId: string, itemId: string): Promise<void> {
  let conversation: Conversation;
  try {conversation = await participants.invoke(context, PARTICIPANT, 'readConversation', {conversationId}) as Conversation;}
  catch {throw 'unbound';}
  if (conversation.archived || !conversation.bindings.some(binding => binding.resourceId === itemId)) throw 'unbound';
  const item = await db.get(`select trashed_at from ${ITEMS} where id=?1`, itemId);
  if (item === undefined || item.trashed_at !== null) throw 'unbound';
}
/** Every source of a saved submission belongs to the item's snapshot. */
function anchored(source: Source, itemId: string, snapshotId: string): boolean {
  const anchor = typeof source.anchor === 'string' ? (JSON.parse(source.anchor) as JsonValue) : source.anchor;
  const same = source.resourceId === itemId && anchor !== null && isJsonObject(anchor) && anchor.paperId === itemId && anchor.snapshotId === snapshotId;
  if (source.kind === KIND && same) return true;
  return source.kind === 'retrieval' && same && anchor !== null && isJsonObject(anchor) && typeof anchor.traceId === 'string' && source.sourceId === 'retrieval:' + anchor.traceId;
}
/** The scope of a session as the package confirms it: the binding and, with a submission, its sources. */
async function confirm(db: Connection, participants: PluginParticipantRegistry, context: ParticipantContext, check: SessionScopeCheck | SessionBindingTarget): Promise<void> {
  // No conversation yet: one may be bound to the resource when its item exists, as Core once checked itself before it bound one.
  if (check.conversationId === null) {
    let present: unknown;
    try {present = (await db.get(`select exists(select 1 from ${ITEMS} where id=?1) as present`, [check.resourceId]))?.present;} catch {throw 'unavailable';}
    if (!Boolean(present)) throw 'unbound';
    return;
  }
  await bound(db, participants, context, check.conversationId, check.resourceId);
  if (check.submission === null) return;
  let saved: Saved | null;
  try {saved = await participants.invoke(context, PARTICIPANT, 'readSubmission', {conversationId: check.conversationId, requestId: check.submission.requestId}) as Saved | null;}
  catch {throw 'unavailable';}
  if (saved === null) throw 'unavailable';
  // A submission without sources keeps the scope it was saved with.
  if (saved.sources.length === 0) {
    const scope = await db.get('select * from agent_paper_submission_scopes where conversation_id=?1 and request_id=?2', [check.conversationId, check.submission.requestId]);
    if (scope === undefined || scope.turn_id !== saved.turnId || scope.paper_id !== check.resourceId || scope.paper_context_snapshot_id !== scopeOf(check.submission).snapshotId) throw 'unbound';
  }
  if (saved.sources.length === 0 && saved.images.length === 0) throw 'unbound';
  for (const source of saved.sources) if (!anchored(source, check.resourceId, scopeOf(check.submission).snapshotId)) throw source.anchor === null ? 'unavailable' : 'unbound';
}
const snapshotRequest = (request: Stated['request']): {paperId: string; snapshotId: string; expectedContextHash: string} => ({paperId: request.binding.resourceId, snapshotId: request.scope.snapshotId, expectedContextHash: request.scope.contextHash});
/** The scope a scope check claims for the saved submission: the snapshot the package saved it under. */
const scopeOf = (submission: NonNullable<SessionScopeCheck['submission']>): {snapshotId: string} => submission.scope as {snapshotId: string};
/** The frozen snapshot of the item, as the test's reading source states it. */
function previewIn(store: AppStore, db: Connection, stated: Stated, fence: Fence | undefined): Promise<PaperContextPreview> {
  let source; try {source = store.requirePaperReadingSource();} catch {throw storage(stated, fence, 'unavailable', 'paper-prepare', 'paper_preparation_unavailable');}
  return source.preview(db, snapshotRequest(stated.request));
}

/** What is settled for a request. With a receipt, the saved submission is the one the request prepared. */
async function lookup(db: Connection, context: ParticipantContext, store: AppStore, participants: PluginParticipantRegistry, stated: Stated): Promise<Settled> {
  const fence = context.fence as Fence | undefined, request = stated.request, {conversationId, requestId} = stated;
  try {await bound(db, participants, context, conversationId, request.binding.resourceId);} catch (code) {throw new PluginDeclaredError(String(code), 'the scope is not confirmed', {});}
  let settled: Settled;
  try {
    settled = await participants.invoke(context, PARTICIPANT, 'lookupPreparation', {operationId: requestId, family: stated.receipt.kind, version: stated.receipt.version, fingerprint: stated.receipt.fingerprint,
      conversationId, requestId, expectedEpoch: stated.expectedEpoch, text: request.text, userInput: request.userInput, phase: 'paper-prepare-replay'}) as Settled;
  } catch (cause) {throw declared(cause);}
  let saved: Saved | null;
  try {saved = await participants.invoke(context, PARTICIPANT, 'readSubmission', {conversationId, requestId}) as Saved | null;}
  catch {throw storage(stated, fence, 'unavailable', 'paper-prepare-read', 'paper_preparation_unavailable');}
  if (saved === null) {
    if (settled.receipt) throw storage(stated, fence, 'corrupt', 'paper-prepare', 'paper_prepare_record_missing');
    // Rows of a submission without its record and receipt.
    const row = await db.get('select exists(select 1 from agent_paper_submission_scopes where conversation_id=?1 and request_id=?2) or exists(select 1 from agent_submission_images where conversation_id=?1 and request_id=?2) as partial', conversationId, requestId);
    if (row?.partial === 1 || row?.partial === 1n) throw storage(stated, fence, 'corrupt', 'paper-prepare', 'paper_prepare_orphaned_data');
    return settled;
  }
  if (!settled.receipt) throw storage(stated, fence, 'conflict', 'paper-prepare', 'legacy_paper_preparation_without_receipt');
  // The saved scope, sources and images are those of the request.
  let scope: readonly string[] | null;
  try {
    const row = await db.get('select turn_id,paper_id,paper_context_snapshot_id,context_hash from agent_paper_submission_scopes where conversation_id=?1 and request_id=?2', conversationId, requestId);
    if (row === undefined) scope = null;
    else {
      if (typeof row.turn_id !== 'string' || typeof row.paper_id !== 'string' || typeof row.paper_context_snapshot_id !== 'string' || typeof row.context_hash !== 'string') throw new TypeError('invalid scope columns');
      scope = [row.turn_id, row.paper_id, row.paper_context_snapshot_id, row.context_hash];
    }
  } catch {throw storage(stated, fence, 'unavailable', 'paper-prepare-scope', 'sql_registration_failed');}
  let expectedImages: readonly SubmissionImageReference[];
  try {expectedImages = await agentPreview.submissionImageReferencesFromPreview(await previewIn(store, db, stated, fence), db);} catch (cause) {throw previewFailure(stated, fence, cause);}
  const valid = (saved.sources.length > 0 || saved.images.length > 0) && saved.sources.every(source => anchored(source, request.binding.resourceId, request.scope.snapshotId));
  const manifest = saved.images.map(image => ({source_id: image.sourceId, content_sha256: image.contentSha256, media_type: image.mediaType, byte_size: BigInt(image.byteSize), ordinal: image.ordinal}));
  if (saved === null || !scope || scope[0] !== saved.turnId || scope[1] !== request.binding.resourceId || scope[2] !== request.scope.snapshotId || scope[3] !== request.scope.contextHash
    || !valid || !isDeepStrictEqual(manifest, expectedImages)) throw storage(stated, fence, 'corrupt', 'paper-prepare', 'paper_prepare_result_invalid');
  return settled;
}

/** Prepares the submission: the sources of the item's frozen snapshot, the record Core keeps, the scope row and the receipt. */
async function prepare(db: Connection, context: ParticipantContext, store: AppStore, participants: PluginParticipantRegistry, stated: Stated): Promise<Settled> {
  const fence = context.fence as Fence | undefined, request = stated.request, {conversationId, requestId} = stated;
  // What is prepared already is not prepared again.
  const replayed = await lookup(db, context, store, participants, stated);
  if (replayed.receipt) return replayed;
  let preview: PaperContextPreview;
  try {preview = await previewIn(store, db, stated, fence);} catch (cause) {throw previewFailure(stated, fence, cause);}
  const sources = [...agentPreview.submissionContextFromPreview(preview)];
  if ((request.scope.retrieval ?? null) !== null) {
    const trace = store.retrievalTraceSource();
    if (trace === null) throw storage(stated, fence, 'unavailable', 'paper-prepare', 'paper_preparation_unavailable');
    const retrieval = request.scope.retrieval ?? null;
    try {sources.push(await consumeIn(trace, db, new RetrievalSelection(retrieval!.traceId, retrieval!.query), RetrievalScope.Paper(request.binding.resourceId, request.scope.snapshotId)));}
    catch {throw storage(stated, fence, 'conflict', 'paper-prepare', 'paper_preparation_conflict');}
  }
  let images;
  try {images = await agentPreview.submissionImagesFromPreview(preview, db, store, null);} catch (cause) {throw previewFailure(stated, fence, cause);}
  if (sources.length === 0 && images.length === 0) throw storage(stated, fence, 'invalid', 'paper-prepare', 'paper_preparation_invalid_input');
  // The host's part of the record is given only when preparing.
  const hostJson = stated.host ?? null;
  if (hostJson === null) throw storage(stated, fence, 'unavailable', 'paper-prepare', 'paper_preparation_unavailable');
  const host = SubmissionInputSerde.decode(encodeJsonValue(hostJson));
  let inserted: {readonly turnId: string};
  try {
    inserted = await participants.invoke({...context, operationAccess: 'write'}, PARTICIPANT, 'insertSubmission', {conversationId, requestId, host: hostJson,
      // The sources are plain JSON values: text and identities.
      context: sources as unknown as JsonValue, images: images.map(image => ({sourceId: image.source_id, contentSha256: image.sha256})),
      identity: {scope: 'reading', resourceId: request.binding.resourceId, revision: request.scope.contextHash}, phase: 'paper-prepare'}) as typeof inserted;
  } catch (cause) {
    if (!(cause instanceof ParticipantError)) throw cause;
    // For a record Core writes, the class names the cause.
    if ((cause.code === 'invalid' || cause.code === 'conflict' || cause.code === 'unavailable') && typeof cause.details === 'object' && cause.details !== null && 'safeCause' in cause.details && String(cause.details.safeCause).startsWith('submission_')) {
      throw storage(stated, fence, cause.code, 'paper-prepare', 'paper_preparation_' + CAUSES[cause.code]);
    }
    throw declared(cause);
  }
  // The scope the submission keeps when it has no sources.
  const scope = await db.get('select paper_id,paper_context_snapshot_id,context_hash from agent_paper_submission_scopes where conversation_id=?1 and request_id=?2', [conversationId, requestId]);
  if (scope !== undefined) {
    if (scope.paper_id !== request.binding.resourceId || scope.paper_context_snapshot_id !== request.scope.snapshotId || scope.context_hash !== request.scope.contextHash) throw storage(stated, fence, 'conflict', 'paper-prepare', 'paper_preparation_conflict');
  } else await db.run('insert into agent_paper_submission_scopes(conversation_id,request_id,turn_id,paper_id,paper_context_snapshot_id,context_hash) values(?1,?2,?3,?4,?5,?6)', [conversationId, requestId, inserted.turnId, request.binding.resourceId, request.scope.snapshotId, request.scope.contextHash]);
  try {
    const receipt = await participants.invoke({...context, operationAccess: 'write'}, PARTICIPANT, 'recordReceipt', {operationId: requestId, family: stated.receipt.kind, version: stated.receipt.version, fingerprint: stated.receipt.fingerprint, phase: 'paper-prepare'}) as {epoch: string; sqlFence: string};
    return {...receipt, receipt: true};
  } catch (cause) {throw declared(cause);}
}

/** The reading kind provided to a store by `run`, the way the application composes it. */
export function kindsWith(run: SessionKindRunner): SessionKindProviders {
  return SessionKindProviders.new([{pluginId: 'sample-reading', packageKey: PACKAGE,
    submissionKinds: [{kind: KIND, instructions: 'Synthetic reading assistant.\n\n', check: {operation: 'confirm_reading_scope', capability: 'reading.scope'},
      prepare: {operation: {name: 'prepare_submission', capability: 'reading.submissions'}, lookup: {name: 'lookup_preparation', capability: 'reading.submissions'}}}]}], run).providers!;
}

/** The reading kind beside the kinds the store has already — the stand-in the test-only constructor gives a store — or alone. */
export function scopeKinds(store: AppStore): SessionKindProviders {
  const run = readingRunner(store), reading = kindsWith(run), existing = store.sessionKinds();
  return existing === null ? reading : existing.with(reading.provider(KIND)!, run);
}
/** The stand-in's operations for one store. Each has the transaction a package's operation has. */
function readingRunner(store: AppStore): SessionKindRunner {
  const participants = createDefaultParticipantRegistry();
  return async call => {
    const guard = await store.connection();
    try {
      const db = guard.raw, fence = guard.fence();
      const context: ParticipantContext = {pluginId: 'sample-reading', packageKey: PACKAGE, operationAccess: 'read', submissionKinds: [KIND], db, store, ...(fence === undefined ? {} : {fence})};
      if (call.operation === 'confirm_reading_scope') {
        await db.exec('BEGIN DEFERRED');
        try {await confirm(db, participants, context, call.payload as unknown as SessionScopeCheck);} catch (code) {throw new PluginDeclaredError(String(code), 'the scope is not confirmed', {});} finally {await db.exec('ROLLBACK').catch(() => undefined);}
        return null;
      }
      const stated = call.payload as unknown as Stated;
      if (call.operation === 'lookup_preparation') {
        await db.exec('BEGIN DEFERRED');
        try {return await lookup(db, context, store, participants, stated);} finally {await db.exec('ROLLBACK').catch(() => undefined);}
      }
      await db.exec('BEGIN IMMEDIATE');
      let prepared: Settled;
      try {prepared = await prepare(db, context, store, participants, stated);} catch (cause) {await db.exec('ROLLBACK'); throw cause;}
      await db.exec('COMMIT');
      return prepared;
    } finally {await guard.close();}
  };
}

/** A store whose reading kind is provided by the stand-in. */
export const withScope = (store: AppStore): AppStore => store.withSessionKinds(scopeKinds(store));
/** A catalog over the store's connection whose reading kind is provided by the stand-in, for fixtures that compose the catalog themselves: a conversation is bound to an item by the stand-in's answer. */
export function scopeCatalog(store: AppStore): SqliteConversationCatalog {
  const catalog = new SqliteConversationCatalog(store.sharedAgentConnection());
  catalog.sessionKinds = () => store.sessionKinds();
  return catalog;
}

/** The binding of a reading session, as the package decides it: the conversation is active and bound to the item, and the item is not in the trash. */
export async function checkBinding(db: Connection, conversation: string, paper: string): Promise<void> {
  const context: ParticipantContext = {pluginId: 'sample-reading', packageKey: PACKAGE, operationAccess: 'read', submissionKinds: [KIND], db, store: undefined as unknown as AppStore};
  try {await bound(db, createDefaultParticipantRegistry(), context, conversation, paper);}
  catch (cause) {throw new ReadingError(cause === 'unbound' ? 'Unbound' : 'Unavailable');}
}
/** The restored input of a reading session keeps the item and its snapshot: every source is the item's, and a submission without sources has an image. */
export function validateRecordWithImages(record: Parameters<typeof validateHostRecord>[0], paper: string, snapshot: string, hasImages: boolean): void {
  // What the host froze into the record is the host's to validate.
  try {validateHostRecord(record, paper);} catch {throw new ReadingError('Unavailable');}
  if (record.input.context.length === 0 && !hasImages) throw new ReadingError('Unbound');
  for (const source of record.input.context) {
    let anchor: JsonValue | null = null;
    try {if (source.anchor !== null) anchor = JSON.parse(String(source.anchor)) as JsonValue;} catch {throw new ReadingError('Unavailable');}
    if (!anchored({...source, anchor}, paper, snapshot)) throw new ReadingError('Unbound');
  }
}

/** The rows of the item and of the conversation's binding, as the original tests name them. */
export const item = {
  bind: (db: Connection, conversation: string) => db.run('insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,?2,?3)', [conversation, KIND, KIND]),
  trash: (db: Connection, trashed: boolean) => db.run('update bibliographic_items set trashed_at=?2 where id=?1', [KIND, trashed ? 'now' : null]),
};
/** The receipt of a saved submission, and the queue request, over the fixture's item. */
export const receiptFor = (saved: {readonly conversation_id: string; readonly request_id: string}) => ({conversationId: saved.conversation_id, requestId: saved.request_id, paperId: KIND, paperContextSnapshotId: SNAPSHOT});
export const queueRequest = (conversationId: string) => ({conversationId, paperId: KIND});
export const resource = KIND, snapshot = SNAPSHOT;
