// Original agent/reading_start/status.rs, c54f796: inspect prior admission, never retry its worker.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { isNilUuid, rustTrim } from '@research-assistant/agent-core/primitives';
import type { AppStore } from '../../storage/index.mts';
import { SqlImmediateDiagnostic } from '../../data-interface/sql-immediate/types.mts';
import { Error, ErrorSerde, StartRequestSerde, type StartRequest } from '../kind-start.mts';
import { confirmScope, storageError, Error as SubmissionError } from '../kind-submission.mts';
import { StartResponse } from '../submission-response.mts';

export type Status = {
  type: 'started';
  result: StartResponse;
} | {
  type: 'unconfirmed';
  detail: SqlImmediateDiagnostic;
};

export interface Response {
  schemaVersion: number;
  intent: StartRequest;
  status: Status;
}
export const ResponseSerde = defineSerde<Response>({
  kind: 'custom',
  read() {
    throw new globalThis.Error('submission start status is serialize-only');
  },
  write(value) {
    const response = value as Response;
    const status: JsonValue = response.status.type === 'started' ? { type: 'started', result: response.status.result.toJSON() } : { type: 'unconfirmed', detail: response.status.detail.toJSON() };
    return {
      schemaVersion: response.schemaVersion,
      intent: decodeJsonValue(StartRequestSerde.encode(response.intent)),
      status,
    };
  },
});
export const agentReadSubmissionStartStatus = (store: AppStore, request: StartRequest, expectedEpoch: string | null): Promise<Response> => readWithEpoch(store, request, expectedEpoch);
/** Whether the submission of a start request was started. Core's own records are
 * inspected first and only say `unconfirmed`; when they say the turn started, the package
 * that provides the kind is asked whether the request is about the scope the submission
 * was saved under, and anything but its confirmation leaves the start unconfirmed. The
 * operation reads; nothing here repairs or starts. */
export async function readWithEpoch(store: AppStore, request: StartRequest, expectedEpoch: string | null): Promise<Response> {
  if ([request.conversationId, request.requestId, request.contextSnapshotId].some(isNilUuid) || rustTrim(request.model.providerId) === '' || rustTrim(request.model.modelId) === '') {
    throw new Error('ConfirmationMismatch');
  }
  const database = store.sharedAgentConnection();
  let observed;
  try {
    if (expectedEpoch !== null) {
      try {
        await database.checkCatalogEpoch(request.requestId, expectedEpoch, 'submission-start-status-epoch');
      } catch (cause) {
        throw new Error('Preparation', storageError(cause));
      }
    }
    observed = await database.inspectSubmissionStart(request);
  } catch (cause) {
    if (cause instanceof Error)
      throw cause;
    throw new Error('RecoveryRequired');
  }
  if (observed.kind === 'unconfirmed') {
    return {
      schemaVersion: 1,
      intent: request,
      status: { type: 'unconfirmed', detail: observed.detail },
    };
  }
  try {
    await confirmScope(store, request, { requestId: request.requestId, scope: request.scope });
  } catch (cause) {
    return {
      schemaVersion: 1,
      intent: request,
      status: {
        type: 'unconfirmed',
        detail: new SqlImmediateDiagnostic(request.requestId, null, null, 'submission-start-status', cause instanceof SubmissionError && cause.kind === 'Unbound' ? 'submission_start_scope_unconfirmed' : 'submission_start_scope_unavailable'),
      },
    };
  }
  return {
    schemaVersion: 1,
    intent: request,
    status: {
      type: 'started',
      result: new StartResponse(request.conversationId, request.requestId, observed.turnId, null, true, observed.outcome),
    },
  };
}
