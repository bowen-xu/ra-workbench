import type {AgentEvent} from '@research-assistant/agent-core/protocol';
import type {Connection} from '../../storage/connection.mts';
import {JournalError} from '../../agent/repository/journal.mts';
interface Pending {conversation: string; turn: string; item: string; lastOrdinal: bigint; text: string;}
/** Arrival order and first-seen key order reproduce the original BodyCoalescer. */
export class BodyCoalescer {
  private readonly index = new Map<string, number>();
  private pending: Pending[] = [];
  async beforeInsert(transaction: Connection, ordinal: bigint, event: AgentEvent): Promise<void> {
    const payload = event.payload();
    if (payload.type !== 'textDelta' && payload.type !== 'reasoningSummaryDelta') {await this.flush(transaction); return;}
    const conversation = event.conversationId();
    const key = [conversation, payload.turnId, payload.itemId].join('/');
    let index = this.index.get(key);
    if (index === undefined) {
      index = this.pending.length; this.index.set(key, index);
      this.pending.push({conversation, turn: payload.turnId, item: payload.itemId, lastOrdinal: ordinal, text: ''});
    }
    const pending = this.pending[index]; if (!pending) throw new JournalError('Corrupt');
    pending.text += payload.text; pending.lastOrdinal = ordinal;
  }
  async flush(transaction: Connection): Promise<void> {
    this.index.clear(); const records = this.pending; this.pending = [];
    for (const pending of records) {
      if (pending.lastOrdinal > 0x7fff_ffff_ffff_ffffn) throw new JournalError('InvalidInput');
      await transaction.run(`update agent_messages set body=body || ?4,last_ordinal=?5
            where conversation_id=?1 and turn_id=?2 and item_id=?3 and completed=0 and last_ordinal<?5`,
        pending.conversation, pending.turn, pending.item, pending.text, pending.lastOrdinal);
    }
  }
}
