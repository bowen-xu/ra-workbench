// Original analysis/workflow_resources.rs; exact running/terminal statement resources.
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {loadText} from '../data.mts';
import type {FailureStatements} from './failure-store.mts';
export class WorkflowResources {
  private constructor(private readonly running: string, private readonly attempt: string, private readonly turn: string, private readonly workflow: string) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<WorkflowResources> {return new WorkflowResources(
      await loadText(catalog, package_, 'literature_library', 'data/analysis-workflow-running.v1.sql', '4d3677bfd565ad387ef539b7255f971bc0f206db79ed99309c0d007d25492dd6'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-workflow-fail-attempt.v1.sql', 'fb6993485367aa59582ec0bc5eb8924009b6b13e8ad4c984aa151fa56f8b4f2f'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-workflow-fail-turn.v1.sql', 'a0f8876c9879b0d8d6e4e06f1c90172c533e52084d0f1088e51d51c2a1d14302'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-workflow-fail-workflow.v1.sql', '1c91ed168d4d8e80d1d50d9c464cefa208b765cfad74be10bd80e9ce5744e440'));}
  failureStatements(): FailureStatements {return {running: this.running, attempt: this.attempt, turn: this.turn, workflow: this.workflow};}
}
