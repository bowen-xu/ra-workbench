// Original analysis/attempt_resources.rs; preserve every accepted original start/complete statement.
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {loadText} from '../data.mts';
import type {StartAttemptStatements, CompleteAttemptStatements} from './attempt-store.mts';
export class AttemptResources {
  private constructor(private readonly startAttempt: string, private readonly startTurn: string, private readonly startWorkflow: string, private readonly completeAttempt: string, private readonly completeTurn: string, private readonly completeWorkflow: string, readonly concept: string) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<AttemptResources> {return new AttemptResources(
      await loadText(catalog, package_, 'literature_library', 'data/analysis-attempt-start-attempt.v1.sql', '2cd0144101683418b3e6c5e53dd3d8c2cb4f2631e67ff78641809d69770a1c47'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-attempt-start-turn.v1.sql', 'b77f476573465c4723ba1d70e3b51608907c174f11aa16e0133cb28d85262c16'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-attempt-start-workflow.v1.sql', '8dd60d8d535de64834faddc502212ca245fa530c8c2391b19dd3649496b59681'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-attempt-complete-attempt.v1.sql', 'c0ed017065572a9a530683b7f28099212f126b6c0a076b334875c307f9dab282'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-attempt-complete-turn.v1.sql', '6eab360768b0523131c299124c53d7eb8b18cff58a533aeb94db60ed2962520e'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-attempt-complete-workflow.v1.sql', '005fdf185413cb94781d9d9ea0be04da24971f0c2ea3b5d2dfce469ce1856608'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-attempt-complete-concept.v1.sql', 'cf5de35d0faeb710873ef0dc1cb5e67bc21bf58aa9647b1ffb305c72f99ea5e0'));}
  start(): StartAttemptStatements {return {attempt: this.startAttempt, turn: this.startTurn, workflow: this.startWorkflow};}
  complete(): CompleteAttemptStatements {return {attempt: this.completeAttempt, turn: this.completeTurn, workflow: this.completeWorkflow};}
}
