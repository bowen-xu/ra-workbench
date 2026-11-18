/** Original core/ai/run_state_repository.rs::finish_run cfg(test), c54f796. */
import type {Connection} from '../../../src/storage/connection.mts';
import {AiError} from '../../../src/ai/error.mts';
import {finishRunIn} from '../../../src/ai/run-state-repository.mts';
import {OwnedTransaction} from '../../../src/hbs-storage/boundary.mts';

export async function finishRun(connection: Connection, runId: string, status: string, errorCode: string | null,
  errorMessage: string | null, usage: readonly [bigint, bigint, bigint, bigint] | null): Promise<void> {
  if (!['needs_review', 'partial', 'failed', 'canceled'].includes(status)) throw new AiError('InvalidInput', '无效的 AI 运行终态');
  try {
    await using transaction = await OwnedTransaction.begin(connection);
    await finishRunIn(transaction.connection, runId, status, errorCode, errorMessage, usage);
    await transaction.commit();
  } catch (cause) {
    if (cause instanceof AiError) throw cause;
    throw AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause)));
  }
}
