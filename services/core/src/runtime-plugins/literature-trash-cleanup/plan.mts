// Original trash_cleanup/plan.rs. A cycle remains deferred to the original per-item transaction position.
import {createHash} from 'node:crypto';
import {CleanupPlanV1Serde, type CleanupPlanV1, type TrashCleanupPreparationV1} from '@research-assistant/workbench-backend-sdk/trash-cleanup';
import {ProblemFailure, TrashCleanupFailure} from './outcome.mts';
const PLAN_SHA256 = 'fb0d5090e40cecd2d317d7a13a1e9216ddc27c4303089a38f49748576612bbf4';
export class CheckedCleanupPlan {
  private constructor(private readonly plan: CleanupPlanV1 | null) {}
  static check(outcome: TrashCleanupPreparationV1): CheckedCleanupPlan {
    if (outcome.status === 'rejected' && outcome.code === 'plan_cycle') return new CheckedCleanupPlan(null);
    if (outcome.status === 'ready') {let matches = false; try {matches = createHash('sha256').update(CleanupPlanV1Serde.encode(outcome.plan)).digest('hex') === PLAN_SHA256;} catch { /* Original serialization failure is a binding mismatch. */ } if (matches) return new CheckedCleanupPlan(outcome.plan);}
    throw new TrashCleanupFailure('preparation', {kind: 'binding'}, {state: 'notStarted'});
  }
  ready(): CleanupPlanV1 {if (this.plan === null) throw new ProblemFailure({kind: 'planCycle'}); return this.plan;}
}
export function checkPreparation(outcome: TrashCleanupPreparationV1): CheckedCleanupPlan {return CheckedCleanupPlan.check(outcome);}
