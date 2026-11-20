// Original literature_analysis/resources.rs; four reviewed reads from one package snapshot.
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {loadText} from '../data.mts';
export interface Statements {readonly workflow: string; readonly latest: string; readonly turns: string; readonly attempts: string}
export class HistoryResources {
  private constructor(private readonly workflow: string, private readonly latest: string, private readonly turns: string, private readonly attempts: string) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<HistoryResources> {return new HistoryResources(
      await loadText(catalog, package_, 'literature_library', 'data/analysis-history-workflow.v1.sql', '22697a7547ff51686852584ef0c1e4a44766f6059056c4d3629c8ac99599b7da'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-history-latest.v1.sql', '26d43786d1905051ee8818a6f1494f6c89d09857691cb9cc76970957aa9be5e4'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-history-turns.v1.sql', '2a232f201bfde60e4fad1472a6c187e80770a88af4e7b76ac1f0a2c3ee1642aa'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-history-attempts.v1.sql', 'feb1f18c9599db1ba6cea1d03a6dafb40fd2f692a3f122b50e449a4c007e1451'));}
  statements(): Statements {return {workflow: this.workflow, latest: this.latest, turns: this.turns, attempts: this.attempts};}
}
