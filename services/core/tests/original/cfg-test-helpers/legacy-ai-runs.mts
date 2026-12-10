/** Original legacy_ai_runs.rs cfg(test) reconciliation; shares the production observation owner. */
import type {Connection} from '../../../src/storage/connection.mts';
import {startupTargets} from '../../../src/agent/repository/legacy-ai-runs.mts';
import {finishRun} from './ai-run-state.mts';
export * from '../../../src/agent/repository/legacy-ai-runs.mts';

export async function reconcileOnStartup(db: Connection): Promise<bigint> {
  const targets = await startupTargets(db);
  for (const [run, status] of targets) {
    try {await finishRun(db, run, status, 'reconciled_shared_turn', '共享 Agent 回合已完成，旧运行状态已恢复', null);}
    catch (cause) {throw new Error('ToSqlConversionFailure', {cause});}
  }
  return BigInt(targets.length);
}
