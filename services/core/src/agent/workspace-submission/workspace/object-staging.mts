// Error mapping only; shared immutable object staging remains its original physical owner.
import type { AppStore } from '../../../storage/index.mts';
import type { FileVersion } from '@research-assistant/agent-core/workspace';
import type { ProposalObjects } from '../../workspace.mts';
import * as staging from '../../workspace/object-staging.mts';
import { Error as E } from '../workspace.mts';

function workspaceAgentError(error: staging.StagingError) {
  return error.kind === 'Lease' ? new E('Lease', error.original) : new E(error.kind);
}

export async function stage(store: AppStore, objects: ProposalObjects, version: FileVersion, bytes: Uint8Array) {
  try {
    await staging.stage(store, objects, version, bytes);
  } catch (cause) {
    if (cause instanceof staging.StagingError)
      throw workspaceAgentError(cause);
    throw cause;
  }
}

export async function recover(store: AppStore) {
  try {
    return await staging.recover(store);
  } catch (cause) {
    if (cause instanceof staging.StagingError)
      throw workspaceAgentError(cause);
    throw cause;
  }
}
