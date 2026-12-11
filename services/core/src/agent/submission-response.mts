// Original agent/submission_response.rs, c54f796: response lifetime never stops a turn.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { TurnOutcomeSerde, type TurnOutcome } from '@research-assistant/agent-core/protocol';
import type { SubmissionAdmission } from './service.mts';
import type { AgentTaskRegistry } from './tasks.mts';

export class StartResponse {
  readonly schemaVersion = 1;
  constructor(readonly conversationId: string, readonly requestId: string, readonly turnId: string, public runId: string | null, readonly alreadyStarted: boolean, readonly outcome: TurnOutcome | null) { }
  withRetainedOwner(tasks: AgentTaskRegistry): this {
    if (this.alreadyStarted && this.runId === null) {
      this.runId = tasks.findTurnReceipt(this.conversationId, this.turnId)?.runId() ?? null;
    }
    return this;
  }
  static fromAdmission(conversationId: string, requestId: string, admitted: SubmissionAdmission): StartResponse {
    return admitted.kind === 'Started' ? new StartResponse(conversationId, requestId, admitted.owned.turn_id, admitted.owned.task.runId(), false, null) : new StartResponse(conversationId, requestId, admitted.turn_id, null, true, admitted.outcome);
  }
  toJSON(): JsonValue {
    return {
      schemaVersion: this.schemaVersion,
      conversationId: this.conversationId,
      requestId: this.requestId,
      turnId: this.turnId,
      ...(this.runId === null ? {} : { runId: this.runId }),
      alreadyStarted: this.alreadyStarted,
      outcome: this.outcome === null ? null : decodeJsonValue(TurnOutcomeSerde.encode(this.outcome)),
    };
  }
}
export const StartResponseSerde = defineSerde<StartResponse>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: false,
    fields: {
      schemaVersion: { shape: { kind: 'u8' } },
      conversationId: { shape: { kind: 'uuid' } },
      requestId: { shape: { kind: 'uuid' } },
      turnId: { shape: { kind: 'uuid' } },
      runId: { shape: { kind: 'option', item: { kind: 'uuid' } }, skipNone: true },
      alreadyStarted: { shape: { kind: 'bool' } },
      outcome: { shape: { kind: 'option', item: TurnOutcomeSerde.shape } },
    },
  },
  encode: value => value,
  decode() {
    throw new Error('start response is serialize-only');
  },
});
