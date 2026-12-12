/** The scope of a session is the package's to confirm (plan 5.18, fourth step). Core asks the package that provides the conversation's kind whether the conversation, bound to the resource, is within the scope of a session — before Core takes its own connection, because the package's operation takes the connection for its own transaction. The transaction is then given the confirmed scope, through which it checks what Core keeps itself: the binding. A refusal is answered the way the authorization inside the transaction gave it when Core looked the resource up itself. */
import { CatalogError } from '@research-assistant/agent-core/conversation';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import { askScope, resourceOf, type Service, type Bound } from '../workspace-scope.mts';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { SubmissionError } from '@research-assistant/agent-core/submission';
import { SqlImmediateFailure } from '../../data-interface/sql-immediate/types.mts';
import type { Connection } from '../../storage/connection.mts';
import * as kind from '../kind-submission.mts';
import { checkBinding as bindingOf, WorkspaceSubmissionError } from '../workspace-submission.mts';

export type { Service, Bound };
/** The resource a submission's context names, as the tools over its execution copy require it: a submission that names none is corrupt input. */
export const requiredResourceOf = (record: SubmissionRecord): string => {
  const resource = resourceOf(record);
  if (resource === null) {
    throw new WorkspaceSubmissionError('Input', new SubmissionError('Corrupt'));
  }
  return resource;
};
/** The scope a transaction is given: the resource and the check of the binding Core keeps itself. Inside the transaction Core checks only the binding. */
export interface ConfirmedScope {
  readonly resource: string;
  checkBinding(db: Connection): Promise<void>;
}
/** The refusal of the scope check, as the kind states it: a scope the package does not confirm is `Unbound`; anything else is `Unavailable`. */
const refused = (cause: unknown) => new WorkspaceSubmissionError(cause instanceof kind.Error && cause.kind === 'Unbound' ? 'Unbound' : 'Unavailable');
const scopeOf = (conversation: string, resource: string): ConfirmedScope => ({ resource, checkBinding: db => bindingOf(db, conversation, resource) });
/** Asks the package that provides the conversation's kind whether the conversation, bound to the resource, is within the scope of a session. A caller that names no resource means the one the conversation is bound to. A nil conversation is not asked about: the operation's own validation and binding check refuse it as before. */
export async function confirmScope(self: Service, conversation: string, resource: string): Promise<ConfirmedScope> {
  if (isNilUuid(conversation))
    return scopeOf(conversation, resource);
  try {
    return scopeOf(conversation, (await askScope(self, conversation, resource)).resource);
  } catch (cause) {
    throw refused(cause);
  }
}
/** The same for a receipt or a binding. */
export const confirmBinding = (self: Service, bound: Bound): Promise<ConfirmedScope> => confirmScope(self, bound.conversation_id, bound.resource_id);
/** A scope the package did not confirm; anything else is not the answer about the scope. */
export const unbound = (cause: unknown): boolean => cause instanceof WorkspaceSubmissionError && cause.kind === 'Unbound';
/** The refusal of a queue's transaction, as the authorizations inside them gave it: a scope the package does not confirm is `NotFound`; a check that cannot be made is `Unavailable`. */
export function queueRefusal(cause: unknown): SqlImmediateFailure {
  return new SqlImmediateFailure('Domain', new CatalogError(unbound(cause) ? 'NotFound' : 'Unavailable'));
}
