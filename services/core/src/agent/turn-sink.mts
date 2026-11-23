// Original agent/turn_sink.rs. The application-owned durable service is the only event commit owner.
import type {EventPayload} from '@research-assistant/agent-core/protocol';
import {RunError, type TurnEventSink} from '@research-assistant/agent-core/runner';
import type {AgentSessionService} from './service.mts';
export class ServiceTurnSink implements TurnEventSink {
  constructor(readonly service: AgentSessionService, readonly conversationId: string, readonly requestId: string, readonly signal?: AbortSignal) {}
  /** Terminal recovery events are owned by the supervisor, even after the turn signal aborts. */
  withoutSignal(): ServiceTurnSink {return new ServiceTurnSink(this.service, this.conversationId, this.requestId);}
  async emit(payload: EventPayload): Promise<void> {try {
    // The execution owner must drain admitted tool/model bookkeeping after
    // cancellation. Direct callers still pass their own signal to
    // AgentSessionService.commitPayload; only this owner drops its aborted
    // observation signal while completing the durable event.
    const signal = this.signal?.aborted ? undefined : this.signal;
    await this.service.commitPayload(this.conversationId, this.requestId, payload, signal);
  } catch {throw new RunError('EventSink');}}
}
