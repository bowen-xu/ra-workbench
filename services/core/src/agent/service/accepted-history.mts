export const MAX_CONVERSATIONS = 256;
// Original service/accepted_history.rs, c54f796. SQLite remains the resync authority.
import { StoreError, type ConversationId } from '@research-assistant/agent-core/conversation';
import { encodeAgentEvent, type AgentEvent } from '@research-assistant/agent-core/protocol';
import type { CommittedBatch } from '@research-assistant/agent-core/session';

export interface AcceptedHistoryUpdate {
  watermark: bigint | null;
  events: AgentEvent[];
  resync_required: boolean;
}
export const idle = (): AcceptedHistoryUpdate => ({
  watermark: null,
  events: [],
  resync_required: false,
});

export class AcceptedHistory {
  readonly records: {
    event: AgentEvent;
    bytes: number;
  }[] = [];
  readonly heads: {
    id: ConversationId;
    seq: bigint;
  }[] = [];
  bytes = 0;
  maxBytes = 4 * 1024 * 1024;
  maxRecords = 4096;
  watermark(id: ConversationId): bigint | null {
    return this.heads.find(head => head.id === id)?.seq ?? null;
  }
  observeSnapshot(id: ConversationId, watermark: bigint): void {
    const known = this.heads.find(head => head.id === id);
    if (known) {
      known.seq = known.seq > watermark ? known.seq : watermark;
    } else {
      if (this.heads.length === MAX_CONVERSATIONS)
        this.heads.shift();
      this.heads.push({ id, seq: watermark });
    }
  }
  push(id: ConversationId, receipt: CommittedBatch): void {
    this.observeSnapshot(id, receipt.watermark);
    for (const event of receipt.events) {
      if (event.conversationId() !== id) {
        this.invalidate(id);
        return;
      }
      let bytes: number;
      try {
        bytes = encodeAgentEvent(event).length;
      } catch {
        this.invalidate(id);
        return;
      }
      if (bytes > this.maxBytes)
        continue;
      this.records.push({ event: event.clone(), bytes });
      this.bytes += bytes;
      while (this.bytes > this.maxBytes || this.records.length > this.maxRecords) {
        const removed = this.records.shift();
        if (removed)
          this.bytes -= removed.bytes;
      }
    }
  }
  invalidate(id: ConversationId): void {
    for (let i = this.heads.length - 1; i >= 0; i--) {
      if (this.heads[i]?.id === id)
        this.heads.splice(i, 1);
    }
    for (let i = this.records.length - 1; i >= 0; i--) {
      const record = this.records[i];
      if (record?.event.conversationId() === id) {
        this.bytes -= record.bytes;
        this.records.splice(i, 1);
      }
    }
  }
  clear(): void {
    this.records.length = 0;
    this.heads.length = 0;
    this.bytes = 0;
  }
  read(id: ConversationId, after: bigint): AcceptedHistoryUpdate | null {
    const watermark = this.watermark(id);
    if (watermark === null) {
      return {
        watermark: null,
        events: [],
        resync_required: true,
      };
    }
    if (watermark > 9007199254740991n)
      throw new StoreError('CorruptHistory');
    if (after > watermark)
      throw new StoreError('InvalidPage');
    if (after === watermark)
      return null;
    const events: AgentEvent[] = [];
    let bytes = 0;
    for (const record of this.records.filter(record => record.event.conversationId() === id && record.event.seq() > after)) {
      if (record.event.seq() !== after + BigInt(events.length) + 1n || events.length === 100 || events.length !== 0 && bytes + record.bytes > 256 * 1024) {
        break;
      }
      events.push(record.event.clone());
      bytes += record.bytes;
    }
    return {
      watermark,
      events,
      resync_required: events.length === 0,
    };
  }
}
