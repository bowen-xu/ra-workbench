import { renderSkillInstructions } from '@research-assistant/agent-core/skills/instructions';
import { validateSteeringInput } from '@research-assistant/agent-core/steering';
// Original service/steering.rs: queue lookup and journal consumption retain one writer lock.
import { AgentEvent, type EventPayload } from '@research-assistant/agent-core/protocol';
import type { ModelMessage, ContentPart } from '@research-assistant/agent-core/model';
import { RunError, TurnInputSource } from '@research-assistant/agent-core/runner';
import { SessionError } from '@research-assistant/agent-core/session';
import type { SteeringScope, SteeringStore } from '@research-assistant/agent-core/steering';
import { SubmissionError, type SubmissionStore } from '@research-assistant/agent-core/submission';
import { content } from '@research-assistant/agent-core/user-input/evidence';
import type { SkillIdentity } from '@research-assistant/agent-core/skills';
import { AgentServiceError, nowMs, type AgentSessionService } from '../service.mts';
import type { AgentCancellation } from '../cancellation.mts';

export class SessionTurnInput extends TurnInputSource {
  constructor(readonly service: AgentSessionService, readonly store: SteeringStore, readonly scope: SteeringScope, readonly evidenceStore: SubmissionStore | null, public injected: Set<SkillIdentity>, readonly cancellation: AgentCancellation | null = null) {
    super();
  }
  private async owned<T>(turn: string, operation: () => Promise<T>): Promise<T> {
    if (turn !== this.scope.turn_id)
      throw new RunError('EventSink');
    let retained;
    try {
      retained = this.service.slot(this.scope.conversation_id, false);
    } catch {
      throw new RunError('EventSink');
    }
    using slot = retained;
    const guard = await slot.lock();
    try {
      const session = guard.owner.value;
      if (!session || session.needsRecovery() || session.projection().activeTurn() !== turn) {
        throw new RunError('EventSink');
      }
      try {
        return await operation();
      } catch {
        throw new RunError('EventSink');
      }
    } finally {
      guard.release();
    }
  }
  override sealForStop(turn: string): Promise<void> {
    return this.owned(turn, () => this.store.sealForStop(this.scope));
  }
  override hasPending(turn: string): Promise<boolean> {
    return this.owned(turn, async () => (await this.store.pending(this.scope, false)).length !== 0);
  }
  override hasPendingOrSeal(turn: string): Promise<boolean> {
    return this.owned(turn, async () => (await this.store.pending(this.scope, true)).length !== 0);
  }
  override async drain(turn: string, finishIfEmpty: boolean): Promise<ModelMessage[]> {
    if (turn !== this.scope.turn_id)
      throw new RunError('EventSink');
    try {
      return await this.consume(finishIfEmpty);
    } catch {
      throw new RunError('EventSink');
    }
  }
  async consume(finishIfEmpty: boolean): Promise<ModelMessage[]> {
    const id = this.scope.conversation_id;
    using slot = this.service.slot(id, false);
    const guard = await slot.lock();
    try {
      const session = guard.owner.value;
      if (!session)
        throw new AgentServiceError('NotOpen');
      if (session.needsRecovery())
        throw new SessionError('RecoveryRequired');
      if (session.projection().activeTurn() !== this.scope.turn_id) {
        throw new AgentServiceError('Active');
      }
      let inputs;
      try {
        inputs = await this.store.pending(this.scope, finishIfEmpty);
      } catch (cause) {
        throw new AgentServiceError('Unavailable', cause);
      }
      if (inputs.length === 0)
        return [];
      if (inputs.length > 64)
        throw new SessionError('InvalidBatch');
      let seq = session.projection().seq();
      const timestamp = nowMs();
      const events: AgentEvent[] = [];
      const messages: ModelMessage[] = [];
      const injected = new Set(this.injected);
      for (const input of inputs) {
        try {
          validateSteeringInput(input);
        } catch {
          throw new SessionError('InvalidBatch');
        }
        if (input.scope.conversation_id !== this.scope.conversation_id || input.scope.turn_id !== this.scope.turn_id) {
          throw new SessionError('InvalidBatch');
        }
        const itemId = input.input_id, turnId = this.scope.turn_id;
        const payloads: EventPayload[] = [
          {
            type: 'itemStarted',
            turnId,
            itemId,
            kind: { type: 'userMessage' },
          },
          {
            type: 'textDelta',
            turnId,
            itemId,
            text: input.text,
          },
          {
            type: 'itemCompleted',
            turnId,
            itemId,
          },
        ];
        for (const payload of payloads) {
          if (seq === 0xffffffffffffffffn)
            throw new SessionError('InvalidBatch');
          try {
            events.push(AgentEvent.new(id, ++seq, timestamp, itemId, payload));
          } catch {
            throw new SessionError('InvalidBatch');
          }
        }
        const parts: ContentPart[] = [];
        for (const prompt of input.skill_instructions) {
          if (![...injected].some(identity => identity.environment_id === prompt.identity.environment_id && identity.source_id === prompt.identity.source_id && identity.revision === prompt.identity.revision)) {
            injected.add(prompt.identity);
            parts.push({ kind: 'text', text: renderSkillInstructions(prompt) });
          }
        }
        let evidence;
        try {
          evidence = this.evidenceStore !== null ? await this.evidenceStore.evidenceContent(input.user_input) : content(input.user_input, () => {
            throw new SubmissionError('Unavailable');
          });
        } catch (cause) {
          throw new AgentServiceError('Unavailable', cause);
        }
        parts.push(...evidence, { kind: 'text', text: input.text });
        messages.push({
          kind: 'user',
          content: parts,
          sourceItemId: itemId,
        });
      }
      const receipt = await session.commit(events, this.cancellation?.signalOwner.signal);
      this.injected = injected;
      this.service.notify(id, receipt);
      return messages;
    } finally {
      guard.release();
    }
  }
}
