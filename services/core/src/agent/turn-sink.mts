// Original agent/turn_sink.rs. The application-owned durable service is the only event commit owner.
import type {EventPayload} from '@research-assistant/agent-core/protocol';
import {RunError, type TurnEventSink} from '@research-assistant/agent-core/runner';
import type {AgentSessionService} from './service.mts';
export class ServiceTurnSink implements TurnEventSink {
  constructor(readonly service: AgentSessionService, readonly conversationId: string, readonly requestId: string) {}
  async emit(payload: EventPayload): Promise<void> {try {await this.service.commitPayload(this.conversationId, this.requestId, payload);} catch {throw new RunError('EventSink');}}
}
