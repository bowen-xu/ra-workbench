import type {Database} from '../database.mts';
import {SqlImmediateFailure, diagnostic} from './types.mts';
import type {SqlImmediateReceipt} from './types.mts';
import {unmanaged} from './kernel.mts';
import * as receipts from './receipts.mts';
import {authorizeResolution} from './steering-handoff-finish.mts';
import type {FinishSteeringHandoff} from './steering-handoff-finish.mts';
import {identity as releaseIdentity} from './steering-handoff-release.mts';
import {identity as cancelIdentity} from './steering-handoff-cancel.mts';
export type SteeringHandoffResolution = {readonly kind: 'unconfirmed'} | {readonly kind: 'finished' | 'released' | 'canceled'; readonly receipt: SqlImmediateReceipt};
export async function inspectSteeringHandoffResolution(database: Database, request: FinishSteeringHandoff): Promise<SteeringHandoffResolution> {
  const original = request.intent.identity(); const identities = [request.identity(), releaseIdentity(request), cancelIdentity(request)];
  const operation = original.operationId; const owner = database.owner; if (!owner) throw unmanaged(operation);
  return owner.inspectionGuard(async snapshot => database.raw.run(async db => {
    let fence = {epoch: snapshot.accepted.epoch, position: snapshot.materialized};
    const phase = 'steering-handoff-resolution';
    if (request.expectedEpoch !== fence.epoch || (request.intent.expectedEpoch !== null && request.intent.expectedEpoch !== fence.epoch)) throw new SqlImmediateFailure('Conflict', diagnostic(operation, fence, phase, 'data_epoch_changed'));
    if (db.inTransaction) return {kind: 'unconfirmed'};
    try {await db.exec('begin deferred;');} catch (cause) {throw receipts.storage(operation, fence, phase, cause);}
    try {
      fence = await receipts.statusFence(db, operation, fence, snapshot.accepted.position);
      await authorizeResolution(db, fence, request, operation, 'remove', phase);
      await receipts.checkCrossKind(db, operation, fence, phase); const prepared = !!await receipts.lookup(db, original, fence, phase);
      let result: SteeringHandoffResolution | undefined;
      for (let index = 0; index < identities.length; index++) {
        const id = identities[index]; await receipts.checkCrossKind(db, id.operationId, fence, phase);
        const receipt = await receipts.lookup(db, id, fence, phase);
        if (receipt) {
          if (result || (index < 2) !== prepared) throw new SqlImmediateFailure('Corrupt', diagnostic(operation, fence, phase, 'handoff_resolution_inconsistent'));
          result = {kind: index === 0 ? 'finished' : index === 1 ? 'released' : 'canceled', receipt};
        }
      }
      if (result) {
        let present; try {present = (await db.get('select exists(select 1 from agent_steering_handoffs where steering_input_id=?1 or operation_id=?2) as present', request.intent.steeringInputId, operation))?.present === 1;}
        catch (cause) {throw receipts.storage(operation, fence, phase, cause);}
        if (present) throw new SqlImmediateFailure('Corrupt', diagnostic(operation, fence, phase, 'handoff_resolution_inconsistent'));
      }
      return result ?? {kind: 'unconfirmed'};
    } finally {
      // Match the original read transaction's rollback-on-drop boundary.
      if (db.inTransaction) await db.exec('rollback;');
    }
  }));
}
