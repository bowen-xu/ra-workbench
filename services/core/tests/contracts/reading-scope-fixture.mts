/** Stand-in session-kind provider for Core contract tests that check scope confirmation. */
import {isJsonObject} from '@research-assistant/agent-core/primitives';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PluginDeclaredError} from '../../src/plugin-data/errors.mts';
import {createDefaultParticipantRegistry, type ParticipantContext, type PluginParticipantRegistry} from '../../src/plugin-data/participants/index.mts';
import {SessionKindProviders, type SessionBindingTarget, type SessionKindRunner, type SessionScopeCheck} from '../../src/agent/session-kinds.mts';
import type {Connection} from '../../src/storage/connection.mts';
import type {AppStore} from '../../src/storage/index.mts';
import {SqliteConversationCatalog} from '../../src/agent/repository/index.mts';

const ITEMS = 'bibliographic_items';
const KIND = 'paper', PARTICIPANT = 'core.agent-sessions', PACKAGE = 'a'.repeat(64);

type Binding = {readonly kind: string; readonly resourceId: string};
type Conversation = {readonly archived: boolean; readonly bindings: readonly Binding[]};
type Source = {readonly kind: string; readonly resourceId: string; readonly sourceId: string; readonly anchor: JsonValue | string | null};
type Saved = {readonly turnId: string; readonly sources: readonly Source[]; readonly images: readonly {readonly sourceId: string; readonly contentSha256: string; readonly mediaType: string; readonly byteSize: string; readonly ordinal: number}[]};

async function bound(db: Connection, participants: PluginParticipantRegistry, context: ParticipantContext, conversationId: string, itemId: string): Promise<void> {
  let conversation: Conversation;
  try {conversation = await participants.invoke(context, PARTICIPANT, 'readConversation', {conversationId}) as Conversation;}
  catch {throw 'unbound';}
  if (conversation.archived || !conversation.bindings.some(binding => binding.resourceId === itemId)) throw 'unbound';
  const item = await db.get(`select trashed_at from ${ITEMS} where id=?1`, itemId);
  if (item === undefined || item.trashed_at !== null) throw 'unbound';
}

function anchored(source: Source, itemId: string, snapshotId: string): boolean {
  const anchor = typeof source.anchor === 'string' ? (JSON.parse(source.anchor) as JsonValue) : source.anchor;
  const same = source.resourceId === itemId && anchor !== null && isJsonObject(anchor) && anchor.paperId === itemId && anchor.snapshotId === snapshotId;
  if (source.kind === KIND && same) return true;
  return source.kind === 'retrieval' && same && anchor !== null && isJsonObject(anchor) && typeof anchor.traceId === 'string' && source.sourceId === 'retrieval:' + anchor.traceId;
}

const scopeOf = (submission: NonNullable<SessionScopeCheck['submission']>): {snapshotId: string} => submission.scope as {snapshotId: string};

async function confirm(db: Connection, participants: PluginParticipantRegistry, context: ParticipantContext, check: SessionScopeCheck | SessionBindingTarget): Promise<void> {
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
  if (saved.sources.length === 0) {
    const scope = await db.get('select * from agent_paper_submission_scopes where conversation_id=?1 and request_id=?2', [check.conversationId, check.submission.requestId]);
    if (scope === undefined || scope.turn_id !== saved.turnId || scope.paper_id !== check.resourceId || scope.paper_context_snapshot_id !== scopeOf(check.submission).snapshotId) throw 'unbound';
  }
  if (saved.sources.length === 0 && saved.images.length === 0) throw 'unbound';
  for (const source of saved.sources) if (!anchored(source, check.resourceId, scopeOf(check.submission).snapshotId)) throw source.anchor === null ? 'unavailable' : 'unbound';
}

export function kindsWith(run: SessionKindRunner): SessionKindProviders {
  return SessionKindProviders.new([{pluginId: 'sample-reading', packageKey: PACKAGE,
    submissionKinds: [{kind: KIND, instructions: 'Synthetic reading assistant.\n\n', check: {operation: 'confirm_reading_scope', capability: 'reading.scope'}}]}], run).providers!;
}

export function scopeKinds(store: AppStore): SessionKindProviders {
  const run = readingRunner(store), reading = kindsWith(run), existing = store.sessionKinds();
  return existing === null ? reading : existing.with(reading.provider(KIND)!, run);
}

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
      throw new PluginDeclaredError('unavailable', 'unsupported synthetic operation', {});
    } finally {await guard.close();}
  };
}

export const withScope = (store: AppStore): AppStore => store.withSessionKinds(scopeKinds(store));
export function scopeCatalog(store: AppStore): SqliteConversationCatalog {
  const catalog = new SqliteConversationCatalog(store.sharedAgentConnection());
  catalog.sessionKinds = () => store.sessionKinds();
  return catalog;
}
