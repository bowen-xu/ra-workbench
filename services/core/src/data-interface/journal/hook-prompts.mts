import type {AgentEvent} from '@research-assistant/agent-core/protocol';
import type {Accepted} from '@research-assistant/data-runtime';
import type {Connection} from '../../storage/connection.mts';
import type {JournalCommand} from './command.mts';
import {JournalError} from '../../agent/repository/journal.mts';
import {readProjection} from '../../agent/repository/context-windows.mts';
import {validatePromptSource} from '../../agent/repository/stop-hook-audit.mts';

function isHook(event: AgentEvent): boolean {const payload = event.payload(); return payload.type === 'itemAccepted' && payload.kind.type === 'hookPrompt';}
export async function validateHookPrompts(database: Connection, command: JournalCommand, pending: readonly Accepted<JournalCommand, bigint>[]): Promise<void> {
  if (!command.events.some(isHook)) return;
  if (process.platform !== 'darwin') throw new JournalError('InvalidInput');
  if ((!database.inTransaction)) {
    // The original unchecked read transaction is rolled back on scope release.
    await database.exec('begin deferred');
    try {await validateHookPromptsInSnapshot(database, command, pending);} finally {await database.exec('rollback');}
  } else await validateHookPromptsInSnapshot(database, command, pending);
}
export async function validateHookPromptsInSnapshot(database: Connection, command: JournalCommand,
  pending: readonly Accepted<JournalCommand, bigint>[]): Promise<void> {
  let history;
  try {history = await readProjection(database, command.conversation_id);} catch (cause) {throw new JournalError('Corrupt', cause);}
  const invocations = new Set<string>();
  const starts: [string, bigint][] = [];
  for (const accepted of pending.filter(record => record.command.conversation_id === command.conversation_id)) {
    for (const event of accepted.command.events) {
      const payload = event.payload();
      if (payload.type === 'itemAccepted' && payload.kind.type === 'hookPrompt') {
        if (invocations.has(payload.kind.invocationId)) throw new JournalError('Corrupt');
        invocations.add(payload.kind.invocationId);
      }
      if (payload.type === 'modelRequestStarted') starts.push([payload.turnId, event.seq()]);
      try {history.apply(event);} catch (cause) {throw new JournalError('Corrupt', cause);}
    }
  }
  if (history.seq() !== command.expected_count) throw new JournalError('Corrupt');
  for (const event of command.events) {
    const payload = event.payload();
    if (payload.type === 'itemAccepted' && payload.kind.type === 'hookPrompt') {
      if (invocations.has(payload.kind.invocationId)) throw new JournalError('InvalidInput');
      invocations.add(payload.kind.invocationId);
      await validatePromptSource(database, event, history, starts);
    }
    if (payload.type === 'modelRequestStarted') starts.push([payload.turnId, event.seq()]);
    try {history.apply(event);} catch (cause) {throw new JournalError('InvalidInput', cause);}
  }
}
