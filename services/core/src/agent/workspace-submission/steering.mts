// Recheck current host binding and immutable workspace resource scope inside steering admission/recovery.
import { SteeringError, validateSteeringInput, type SteeringInput, type SteeringScope } from '@research-assistant/agent-core/steering';
import type { Connection } from '../../storage/connection.mts';
import {
  enqueueScopedSteering,
  recoverScopedSteering,
  verifyTurnSubmissionScope,
  type SteeringScopeAdapter,
} from '../submission-pipeline/index.mts';
import { validateScope, WorkspaceSubmissionError, type WorkspaceSubmissionService } from '../workspace-submission.mts';
import { WORKSPACE_SUBMISSION_SQL as SQL } from './original-sql.mts';
import { confirmScope, unbound, type ConfirmedScope, type Service } from './scope.mts';

/** The package that provides the conversation's kind confirms the scope before Core takes its connection; the transaction then checks the binding alone. */
async function confirmed(self: Service, resource: string, conversation: string): Promise<ConfirmedScope> {
  try {
    return await confirmScope(self, conversation, resource);
  } catch (cause) {
    throw new SteeringError(unbound(cause) ? 'Closed' : 'Unavailable');
  }
}

function workspaceSteeringAdapter(scope: ConfirmedScope): SteeringScopeAdapter {
  return {
    checkBinding: db => scope.checkBinding(db),
    isUnboundError: cause => cause instanceof WorkspaceSubmissionError && cause.kind === 'Unbound',
    validateSubmissionRecord: record => validateScope(record, scope.resource),
  };
}

// The input is validated, as the store validates it, before anything is asked of a package.
export async function steer(self: WorkspaceSubmissionService, workspaceResource: string, input: SteeringInput) {
  validateSteeringInput(input);
  const scope = await confirmed(self, workspaceResource, input.scope.conversation_id);
  return enqueueScopedSteering(
    self.store,
    input,
    workspaceSteeringAdapter(scope),
    SQL['steering.rs:check_scope'][0],
  );
}

export async function recoverSteering(self: WorkspaceSubmissionService, workspaceResource: string, scope: SteeringScope) {
  const confirmedScope = await confirmed(self, workspaceResource, scope.conversation_id);
  return recoverScopedSteering(
    self.store,
    scope,
    workspaceSteeringAdapter(confirmedScope),
    SQL['steering.rs:check_scope'][0],
  );
}

export async function checkScope(db: Connection, scope: ConfirmedScope, steering: SteeringScope) {
  return verifyTurnSubmissionScope(
    db,
    steering,
    workspaceSteeringAdapter(scope),
    SQL['steering.rs:check_scope'][0],
  );
}
