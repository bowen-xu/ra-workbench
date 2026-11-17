import type {AgentEvent} from '@research-assistant/agent-core/protocol';
import {JournalError} from '../../agent/repository/journal.mts';
import {journalOperationId} from '../operation-identity.mts';

export interface JournalCommand {
  readonly schema_version: number;
  readonly conversation_id: string;
  readonly batch_id: string;
  readonly expected_count: bigint;
  readonly events: readonly AgentEvent[];
  readonly new_title: string | null;
  readonly accepted_at_ms: bigint;
}
const SPACE = /^[\u0009-\u000d\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\u0009-\u000d\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/gu;
export function resultCount(command: JournalCommand): bigint {
  const count = command.expected_count + BigInt(command.events.length);
  if (command.expected_count < 0n || count > 0x7fff_ffff_ffff_ffffn) throw new JournalError('InvalidInput');
  return count;
}
export function check(command: JournalCommand): void {
  const nil = '00000000-0000-0000-0000-000000000000';
  if (command.schema_version !== 1 || command.conversation_id === nil || command.batch_id === nil
    || command.accepted_at_ms < 0n || command.accepted_at_ms > 253402300799999n || command.events.length > 500
    || (!command.events.length && command.new_title === null)
    || (command.new_title !== null && (!command.new_title.replace(SPACE, '') || [...command.new_title].length > 180 || command.expected_count !== 0n))) {
    throw new JournalError('InvalidInput');
  }
  resultCount(command);
  for (const [index, event] of command.events.entries()) {
    if (event.conversationId() !== command.conversation_id || event.seq() !== command.expected_count + BigInt(index) + 1n) throw new JournalError('InvalidInput');
    if (event.payload().type === 'conversationRolledBack' && (command.events.length !== 1 || command.new_title !== null)) throw new JournalError('InvalidInput');
  }
}
export function operation(command: JournalCommand): string {return journalOperationId(command.conversation_id, command.batch_id);}
export const JournalCommand = {
  new(conversationId: string, batchId: string, expectedCount: bigint, events: readonly AgentEvent[], title: string | null, acceptedAtMs: bigint): JournalCommand {
    const command = {schema_version: 1, conversation_id: conversationId, batch_id: batchId, expected_count: expectedCount,
      events, new_title: title === null ? null : title.replace(SPACE, ''), accepted_at_ms: acceptedAtMs};
    check(command); return command;
  }, check, resultCount, operation,
};
