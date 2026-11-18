/** Original core/ai/mod.rs and reading_support.rs cfg(test) helpers, c54f796. */
import type {Connection} from '../../../src/storage/connection.mts';
import type {PaperReadingFacts, ParseRunRecord} from '../../../src/ai/reading-support.mts';
import {finishRun} from './ai-run-state.mts';

export function finishReconciledRun(connection: Connection, runId: string, status: string): Promise<void> {
  return finishRun(connection, runId, status, 'reconciled_shared_turn', '共享 Agent 回合已完成，旧运行状态已恢复', null);
}

export async function latestParseRun(facts: PaperReadingFacts, attachmentId: string, contentSha256: string): Promise<ParseRunRecord | null> {
  const value = await facts.latestParseRunWithSource(attachmentId, contentSha256);
  return value === null ? null : value[0];
}
