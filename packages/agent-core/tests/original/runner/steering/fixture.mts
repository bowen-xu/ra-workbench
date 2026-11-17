// Original tests/runner/steering.rs shared admitted-input fixture, Workbench c54f796.
import {TurnInputSource} from '@research-assistant/agent-core/runner'; import type {ModelMessage} from '@research-assistant/agent-core/model';
import {Sink, uuid} from '../fixture.mts';
export class Input extends TurnInputSource {
  readonly closing: boolean[] = [];
  constructor(readonly sink: Sink, readonly drains: ModelMessage[][] = [], public nextId = 1000n) {super();}
  override async sealForStop(): Promise<void> {this.closing.push(true);}
  async hasPending(): Promise<boolean> {return this.drains.some(batch => batch.length !== 0);}
  async hasPendingOrSeal(): Promise<boolean> {this.closing.push(true); return this.drains.some(batch => batch.length !== 0);}
  async drain(turnId: string, finishIfEmpty: boolean): Promise<ModelMessage[]> {
    this.closing.push(finishIfEmpty); const messages = this.drains.splice(0).flat();
    for (const message of messages) if (message.kind === 'user') {
      const itemId = uuid(this.nextId); this.nextId = (this.nextId + 1n) & ((1n << 64n) - 1n);
      await this.sink.emit({type: 'itemStarted', turnId, itemId, kind: {type: 'userMessage'}});
      for (const part of message.content) if (part.kind === 'text') await this.sink.emit({type: 'textDelta', turnId, itemId, text: part.text});
      await this.sink.emit({type: 'itemCompleted', turnId, itemId});
    }
    return messages;
  }
}
export const user = (text: string, sourceItemId: string | null = null): ModelMessage => ({kind: 'user', content: [{kind: 'text', text}], sourceItemId});
export function userTexts(messages: readonly ModelMessage[]): string[] {return messages.flatMap(message => message.kind === 'user' ? message.content.flatMap(part => part.kind === 'text' ? [part.text] : []) : []);}
