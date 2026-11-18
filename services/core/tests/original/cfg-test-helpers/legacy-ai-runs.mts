/** Original legacy_ai_runs.rs cfg(test) reconciliation; shares the production observation owner. */
import type {Connection} from '../../../src/storage/connection.mts';
import {startupTargets} from '../../../src/agent/repository/legacy-ai-runs.mts';
import {finishReconciledRun} from './ai.mts';
export * from '../../../src/agent/repository/legacy-ai-runs.mts';

export async function reconcileOnStartup(db: Connection): Promise<bigint> {
  const targets = await startupTargets(db);
  for (const [run, status] of targets) {
    try {await finishReconciledRun(db, run, status);}
    catch (cause) {throw new Error('ToSqlConversionFailure', {cause});}
  }
  return BigInt(targets.length);
}
