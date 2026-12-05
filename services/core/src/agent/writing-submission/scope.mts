/** The scope of a session is the package's to confirm (plan 5.18, fourth step). Core asks the package that provides the conversation's kind whether the conversation, bound to the resource, is within the scope of a session — before Core takes its own connection, because the package's operation takes the connection for its own transaction. The transaction is then given the confirmed scope, through which it checks what Core keeps itself: the binding. A refusal is answered the way the authorization inside the transaction gave it when Core looked the resource up itself. */
import {CatalogError} from '@research-assistant/agent-core/conversation';
import {isNilUuid} from '@research-assistant/agent-core/primitives';
import {SqlImmediateFailure} from '../../data-interface/sql-immediate/types.mts';
import type {Connection} from '../../storage/connection.mts';
import type {AppStore} from '../../storage/index.mts';
import * as kind from '../kind-submission.mts';
import {checkBinding as bindingOf, WritingSubmissionError} from '../writing-submission.mts';

/** A service, as the scope needs it: its store. */
export interface Service {readonly store: AppStore}
/** A receipt or a binding: the conversation and the resource it names. */
interface Bound {readonly conversation_id: string; readonly manuscript_id: string}
/** The scope a transaction is given: the resource and the check of the binding Core keeps itself. Inside the transaction Core checks only the binding. */
export interface ConfirmedScope {readonly resource: string; checkBinding(db: Connection): Promise<void>}

/** The refusal of the scope check, as the kind states it: a scope the package does not confirm is `Unbound`; anything else is `Unavailable`. */
const refused = (cause: unknown) => new WritingSubmissionError(cause instanceof kind.Error && cause.kind === 'Unbound' ? 'Unbound' : 'Unavailable');
const scopeOf = (conversation: string, resource: string): ConfirmedScope => ({resource, checkBinding: db => bindingOf(db, conversation, resource)});

/** The one resource the conversation is bound to: none is `Unbound`, several are `Unavailable`. */
async function boundResource(store: AppStore, conversation: string): Promise<string> {
  let guard; try {guard = await store.connection();} catch {throw new kind.Error('Unavailable');}
  try {
    let rows; try {rows = await guard.raw.all('select resource_id from agent_conversation_bindings where conversation_id=?1', [conversation]);} catch {throw new kind.Error('Unavailable');}
    if (rows.length === 0) throw new kind.Error('Unbound'); if (rows.length !== 1) throw new kind.Error('Unavailable'); return String(rows[0]!.resource_id);
  } finally {await guard.close();}
}

/** Asks the package that provides the conversation's kind whether the conversation, bound to the resource, is within the scope of a session. A caller that names no resource means the one the conversation is bound to. A nil conversation is not asked about: the operation's own validation and binding check refuse it as before. */
export async function confirmScope(self: Service, conversation: string, resource: string): Promise<ConfirmedScope> {
  if (isNilUuid(conversation)) return scopeOf(conversation, resource);
  try {
    const bound = isNilUuid(resource) ? await boundResource(self.store, conversation) : resource;
    await kind.confirmBoundKind(self.store, {conversationId: conversation, resourceId: bound}, null);
    return scopeOf(conversation, bound);
  } catch (cause) {throw refused(cause);}
}
/** The same for a receipt or a binding. */
export const confirmBinding = (self: Service, bound: Bound): Promise<ConfirmedScope> => confirmScope(self, bound.conversation_id, bound.manuscript_id);
/** A scope the package did not confirm; anything else is not the answer about the scope. */
export const unbound = (cause: unknown): boolean => cause instanceof WritingSubmissionError && cause.kind === 'Unbound';
/** The refusal of a queue's transaction, as the authorizations inside them gave it: a scope the package does not confirm is `NotFound`; a check that cannot be made is `Unavailable`. */
export function queueRefusal(cause: unknown): SqlImmediateFailure {return new SqlImmediateFailure('Domain', new CatalogError(unbound(cause) ? 'NotFound' : 'Unavailable'));}
