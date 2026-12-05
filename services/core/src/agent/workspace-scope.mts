/** The scope of a session over a resource, and of work already admitted on one, is the package's to confirm (plan 5.18, fourth step). Core asks the package that provides the resource's kind before it takes its own connection, because the package's operation takes the connection for its own transaction. A transaction over an execution workspace is then given the scope and checks Core's own records; the resource's own state is the package's and is not looked up. */
import {isNilUuid} from '@research-assistant/agent-core/primitives';
import {normalizeUuid as parseUuid} from '@research-assistant/agent-core/conversation';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../storage/index.mts';
import {WorkspaceError as RepositoryError} from './repository/execution-workspaces.mts';
import * as kind from './kind-submission.mts';
import {field} from './text-tools/json.mts';

/** A service, as the scope needs it: its store. */
export interface Service {readonly store: AppStore}
/** A binding or a receipt: the conversation and the resource it names. */
export interface Bound {readonly conversation_id: string; readonly manuscript_id: string}
/** The scope a transaction over an execution workspace is given: the resource the package confirmed. */
export interface ConfirmedScope {readonly resource: string}
/** The scope of Core's own recovery of a resource. No package is asked: recovery runs at startup, before any package can answer, and settles Core's records alone. */
export const recoveryScope = (resource: string): ConfirmedScope => ({resource});
/** A caller that names no resource means the one the conversation is bound to. */
const NIL = '00000000-0000-0000-0000-000000000000';

/** The one resource the conversation is bound to: none is `Unbound`, several are `Unavailable`. */
export async function boundResource(store: AppStore, conversation: string): Promise<string> {
  let guard; try {guard = await store.connection();} catch {throw new kind.Error('Unavailable');}
  try {
    let rows; try {rows = await guard.raw.all('select resource_id from agent_conversation_bindings where conversation_id=?1', [conversation]);} catch {throw new kind.Error('Unavailable');}
    if (rows.length === 0) throw new kind.Error('Unbound'); if (rows.length !== 1) throw new kind.Error('Unavailable'); return String(rows[0]!.resource_id);
  } finally {await guard.close();}
}

/** Asks the package that provides the conversation's kind whether the conversation, bound to the resource, is within the scope of a session. A caller that names no resource means the one the conversation is bound to. A nil conversation is not asked about: the operation's own validation and binding check refuse it as before. Refused as the kind states it: a scope the package does not confirm is `Unbound`; anything else is `Unavailable`. */
export async function askScope(self: Service, conversation: string, resource: string): Promise<ConfirmedScope> {
  if (isNilUuid(conversation)) return {resource};
  const bound = isNilUuid(resource) ? await boundResource(self.store, conversation) : resource;
  await kind.confirmBoundKind(self.store, {conversationId: conversation, resourceId: bound}, null);
  return {resource: bound};
}

/** The refusal of an execution workspace's scope as its repository states its own: a scope the package does not confirm is the `Denied` its visibility check gave while Core looked the resource up itself; a check that cannot be made is its `Storage`. */
const repositoryRefusal = (cause: unknown) => new RepositoryError(cause instanceof kind.Error && cause.kind === 'Unbound' ? 'Denied' : 'Storage');
/** The scope a transaction over an execution workspace is given, for the resource the caller names. Asked before the caller's connection and refused the way the transaction's own check refused, so every caller refuses as it did. */
export async function confirmWorkspace(self: Service, conversation: string, resource: string): Promise<ConfirmedScope> {
  try {return await askScope(self, conversation, resource);} catch (cause) {throw repositoryRefusal(cause);}
}
/** The same for a binding or a receipt. */
export const confirmBoundWorkspace = (self: Service, bound: Bound): Promise<ConfirmedScope> => confirmWorkspace(self, bound.conversation_id, bound.manuscript_id);
/** Asks the package that provides the resource's kind whether work Core already admitted on the resource may continue on it. No conversation is named, because the conversation may be archived or unbound by then; the transaction checks Core's own records. Refused as `confirmWorkspace` refuses. */
export async function confirmAdmitted(self: Service, resourceKind: string, resource: string): Promise<ConfirmedScope> {
  try {await kind.confirmAdmitted(self.store, resourceKind, resource); return {resource};} catch (cause) {throw repositoryRefusal(cause);}
}
/** The resource a submission's context names, as its tools read it: the first source whose anchor carries one. None is null. */
export function resourceOf(record: SubmissionRecord): string | null {for (const source of record.input.context) if (source.anchor !== null) try {const value = field(decodeJsonValue(Buffer.from(source.anchor)), 'manuscriptId'); if (typeof value === 'string') return parseUuid(value);} catch {} return null;}
/** The same for a submission: its conversation and the resource its context names, or the one the conversation is bound to when it names none. */
export const confirmSubmissionWorkspace = (self: Service, record: SubmissionRecord): Promise<ConfirmedScope> => confirmWorkspace(self, record.conversation_id, resourceOf(record) ?? NIL);
