import {CatalogError} from '@research-assistant/agent-core/conversation';
import type {Database} from '../database.mts';
import {SqlImmediateFailure, diagnostic} from './types.mts';
import {admissionError, unmanaged} from './kernel.mts';
export async function checkCatalogEpoch(database: Database, operation: string, expected: string, phase: string): Promise<void> {
  if (operation === '00000000-0000-0000-0000-000000000000' || expected === '00000000-0000-0000-0000-000000000000') throw new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));
  const owner = database.owner; if (!owner) throw unmanaged(operation);
  const state = await owner.inspect().catch(cause => {throw admissionError(operation, cause);});
  if (state.accepted.epoch !== expected) throw new SqlImmediateFailure('Conflict', diagnostic(operation,
    {epoch: state.accepted.epoch, position: state.materialized}, phase, 'data_epoch_changed'));
}
