/** The package that provides the reading kind, as Core's tests stand in for it while
 * part of the reading session still runs in Core (plan 5.18, third step, second item).
 * Core's checks cannot run that package, so this stand-in answers its scope check the
 * way the package's operation does: the same decisions over the same rows, read
 * through the same Core participant. The operation itself is exercised with the
 * package, in the package's own repository. */
import {isJsonObject} from '@research-assistant/agent-core/primitives';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PluginDeclaredError} from '../../src/plugin-data/errors.mts';
import {createDefaultParticipantRegistry, type ParticipantContext, type PluginParticipantRegistry} from '../../src/plugin-data/participants/index.mts';
import {SessionKindProviders, type SessionKindRunner, type SessionScopeCheck} from '../../src/agent/session-kinds.mts';
import type {Connection} from '../../src/storage/connection.mts';
import type {AppStore} from '../../src/storage/index.mts';

const KIND = 'paper', PARTICIPANT = 'core.agent-sessions', PACKAGE = 'a'.repeat(64), SNAPSHOT = 'paper-context-snapshot';

type Binding = {readonly kind: string; readonly resourceId: string};
type Conversation = {readonly archived: boolean; readonly bindings: readonly Binding[]};
type Saved = {readonly turnId: string; readonly sources: readonly {readonly kind: string; readonly resourceId: string; readonly sourceId: string; readonly anchor: JsonValue | null}[];
  readonly images: readonly {readonly sourceId: string}[]};

/** The decisions of the operation, with the codes a package declares for them. */
async function confirm(db: Connection, store: AppStore, participants: PluginParticipantRegistry, check: SessionScopeCheck): Promise<void> {
  const context: ParticipantContext = {pluginId: 'sample-reading', packageKey: PACKAGE, operationAccess: 'read', submissionKinds: [KIND], db, store};
  let conversation: Conversation;
  // A conversation that is not this kind's is not bound to the item.
  try {conversation = await participants.invoke(context, PARTICIPANT, 'readConversation', {conversationId: check.conversationId}) as Conversation;}
  catch {throw 'unbound';}
  if (conversation.archived || !conversation.bindings.some(binding => binding.resourceId === check.resourceId)) throw 'unbound';
  // The item is still a usable host of a session.
  const item = await db.get('select trashed_at from bibliographic_items where id=?1', check.resourceId);
  if (item === undefined || item.trashed_at !== null) throw 'unbound';
  if (check.submission === null) return;
  let saved: Saved | null;
  try {saved = await participants.invoke(context, PARTICIPANT, 'readSubmission', {conversationId: check.conversationId, requestId: check.submission.requestId}) as Saved | null;}
  catch {throw 'unavailable';}
  if (saved === null) throw 'unavailable';
  // A submission without sources keeps the scope it was saved with.
  if (saved.sources.length === 0) {
    const scope = await db.get('select * from agent_paper_submission_scopes where conversation_id=?1 and request_id=?2', [check.conversationId, check.submission.requestId]);
    if (scope === undefined || scope.turn_id !== saved.turnId || scope.paper_id !== check.resourceId || scope.paper_context_snapshot_id !== check.submission.snapshotId) throw 'unbound';
  }
  if (saved.sources.length === 0 && saved.images.length === 0) throw 'unbound';
  for (const source of saved.sources) {
    const anchor = source.anchor;
    const same = source.resourceId === check.resourceId && anchor !== null && isJsonObject(anchor) && anchor.paperId === check.resourceId && anchor.snapshotId === check.submission.snapshotId;
    if (source.kind === KIND && same) continue;
    if (source.kind === 'retrieval' && same && anchor !== null && isJsonObject(anchor) && typeof anchor.traceId === 'string' && source.sourceId === 'retrieval:' + anchor.traceId) continue;
    throw 'unbound';
  }
}

/** The reading kind provided to a store by `run`, the way the application composes it. */
export function kindsWith(run: SessionKindRunner): SessionKindProviders {
  return SessionKindProviders.new([{pluginId: 'sample-reading', packageKey: PACKAGE,
    submissionKinds: [{kind: KIND, instructions: 'Synthetic reading assistant.\n\n', check: {operation: 'confirm_reading_scope', capability: 'reading.scope'}}]}], run).providers!;
}

/** The reading kind with this stand-in as its provider, for one store. */
export function scopeKinds(store: AppStore): SessionKindProviders {
  const participants = createDefaultParticipantRegistry();
  return kindsWith(async call => {
    const guard = await store.connection();
    try {
      await guard.raw.exec('BEGIN DEFERRED');
      try {await confirm(guard.raw, store, participants, call.payload as unknown as SessionScopeCheck);}
      catch (code) {throw new PluginDeclaredError(String(code), 'the scope is not confirmed', {});}
      finally {await guard.raw.exec('ROLLBACK').catch(() => undefined);}
    } finally {await guard.close();}
  });
}

/** A store whose reading kind is provided by the stand-in. */
export const withScope = (store: AppStore): AppStore => store.withSessionKinds(scopeKinds(store));

/** The rows of the item and of the conversation's binding, as the original tests name them. */
export const item = {
  bind: (db: Connection, conversation: string) => db.run('insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,?2,?3)', [conversation, KIND, KIND]),
  trash: (db: Connection, trashed: boolean) => db.run('update bibliographic_items set trashed_at=?2 where id=?1', [KIND, trashed ? 'now' : null]),
};
/** The receipt of a saved submission, and the queue request, over the fixture's item. */
export const receiptFor = (saved: {readonly conversation_id: string; readonly request_id: string}) => ({conversationId: saved.conversation_id, requestId: saved.request_id, paperId: KIND, paperContextSnapshotId: SNAPSHOT});
export const queueRequest = (conversationId: string) => ({conversationId, paperId: KIND});
export const resource = KIND, snapshot = SNAPSHOT;
