// Original analysis/recovery_resources.rs. Interrupt and shared submission recovery preserve their original order.
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {loadText} from '../data.mts';
import type {Connection} from '../../storage/connection.mts';
import {interruptSubmissions, type RecoveryStatements} from '../../ai/candidate-recovery.mts';
export class RecoveryResources {
  private constructor(private readonly candidates: string, private readonly targets: string, private readonly runStage: string, private readonly run: string, private readonly attempt: string, private readonly turn: string, private readonly concept: string, private readonly workflow: string, private readonly audit: string, private readonly interruptSql: string) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<RecoveryResources> {return new RecoveryResources(
      await loadText(catalog, package_, 'literature_library', 'data/analysis-recovery-candidates.v1.sql', '3fd2374c30e70aa7992b9ac6e4dbc5dc0e5f8874b783ed1eb4cdd5866f12463b'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-recovery-targets.v1.sql', '4cc1bc45c270510d09de8e0000884f190a85bd77a1a0c259243c8f2b3498e072'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-recovery-run-stage.v1.sql', 'c495116ed4419e4e3a2c2a184ff53cfc6c95271895d9ce3848d24ceb9c95d18d'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-recovery-run.v1.sql', 'ea3c8f1049ef73a3938f83115ad64efcc20f17241ac2447845b4a0630644ca5d'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-recovery-attempt.v1.sql', '17c661c83a4766fc98d312804263a90298ea1f3aacfe96bb9640f2f292bdf83a'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-recovery-turn.v1.sql', '5e722f48868df5f1f1c78c04593d3b02d37475ca71b49a48e7efe6957ebd66d9'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-recovery-concept.v1.sql', 'cf5de35d0faeb710873ef0dc1cb5e67bc21bf58aa9647b1ffb305c72f99ea5e0'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-recovery-workflow.v1.sql', 'aa0a7f7724cad693d62d605278963860de12d5df568aed950d663e0a1573b659'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-recovery-audit.v1.sql', '65944c6b13103ab21574cc53168af959dd117b47636cc5eea2790b825287f337'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-recovery-interrupt.v1.sql', 'd9943119a214edd3648dc0c879a004eca35f61ae5fd8aff1fed87faab06cd94e'));}
  statements(): RecoveryStatements {return {candidates: this.candidates, targets: this.targets, runStage: this.runStage, run: this.run, attempt: this.attempt, turn: this.turn, concept: this.concept, workflow: this.workflow, audit: this.audit};}
  async interrupt(connection: Connection): Promise<void> {await connection.exec(this.interruptSql); await interruptSubmissions(connection);}
}
