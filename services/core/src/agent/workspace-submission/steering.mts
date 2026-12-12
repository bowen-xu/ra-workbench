// Recheck current host binding and immutable workspace resource scope inside steering admission/recovery.
import { validateScope, WorkspaceSubmissionError, type WorkspaceSubmissionService } from '../workspace-submission.mts';
import { confirmScope, unbound, type ConfirmedScope, type Service } from './scope.mts';
import { SqliteSteeringStore } from '../repository/steering.mts';
import * as skillsSteering from '../skills/steering.mts';
import { SteeringError, validateSteeringInput, type SteeringInput, type SteeringScope } from '@research-assistant/agent-core/steering';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { Connection } from '../../storage/connection.mts';
import { read } from '../repository/submissions.mts';
import { WORKSPACE_SUBMISSION_SQL as SQL } from './original-sql.mts';

const uuid = defineSerde<string>({ kind: 'uuid' });
/** The package that provides the conversation's kind confirms the scope before Core takes its connection; the transaction then checks the binding alone. */
async function confirmed(self: Service, resource: string, conversation: string): Promise<ConfirmedScope> {
  try {
    return await confirmScope(self, conversation, resource);
  } catch (cause) {
    throw new SteeringError(unbound(cause) ? 'Closed' : 'Unavailable');
  }
}
// The input is validated, as the store validates it, before anything is asked of a package.
export async function steer(self: WorkspaceSubmissionService, workspaceResource: string, input: SteeringInput) {
  validateSteeringInput(input);
  const scope = await confirmed(self, workspaceResource, input.scope.conversation_id);
  const confirmedResources = await skillsSteering.confirmSkillResources(self.store, input);
  return new SqliteSteeringStore(self.store.sharedAgentConnection()).enqueueWithResources(input, db => checkScope(db, scope, input.scope), (db, input) => skillsSteering.prepare(db, self.store, input, confirmedResources));
}

export async function recoverSteering(self: WorkspaceSubmissionService, workspaceResource: string, scope: SteeringScope) {
  const confirmedScope = await confirmed(self, workspaceResource, scope.conversation_id);
  return new SqliteSteeringStore(self.store.sharedAgentConnection()).recoverableChecked(scope, db => checkScope(db, confirmedScope, scope));
}

export async function checkScope(db: Connection, scope: ConfirmedScope, steering: SteeringScope) {
  try {
    await scope.checkBinding(db);
  } catch (cause) {
    throw new SteeringError(cause instanceof WorkspaceSubmissionError && cause.kind === 'Unbound' ? 'Closed' : 'Unavailable');
  }
  let row;
  try {
    row = await db.get(SQL['steering.rs:check_scope'][0], [steering.conversation_id, steering.turn_id]);
  } catch {
    throw new SteeringError('Unavailable');
  }
  if (!row)
    throw new SteeringError('Closed');
  let request: string;
  try {
    request = uuid.decode(encodeJsonValue(String(row.request_id)));
  } catch {
    throw new SteeringError('Invalid');
  }
  let record;
  try {
    record = await read(db, steering.conversation_id, request);
  } catch {
    throw new SteeringError('Unavailable');
  }
  if (record === null)
    throw new SteeringError('Closed');
  try {
    validateScope(record, scope.resource);
  } catch {
    throw new SteeringError('Closed');
  }
}
