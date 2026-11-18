// Original literature_reading_history/resources.rs. Capture original fixed text from one accepted package snapshot.
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {loadText} from '../data.mts';
import {HistoryResources} from '../literature-analysis/resources.mts';
import {PreparationResources} from '../literature-context/preparation.mts';
export class ReadingHistoryResources {
  private constructor(readonly preparation: PreparationResources, readonly history: HistoryResources, readonly sessionList: string, readonly sessionArchive: string, readonly sessionTurns: string, readonly turnDebug: string, readonly bootstrapAttachments: string) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<ReadingHistoryResources> {
    return new ReadingHistoryResources(await PreparationResources.load(catalog, package_), await HistoryResources.load(catalog, package_),
      await loadText(catalog, package_, 'literature_library', 'data/reading-history-session-list.v1.sql', '737ebb2ae7aaa0f3687e8738d6ce1c1429ed824b815409a35f90e761cce5946f'),
      await loadText(catalog, package_, 'literature_library', 'data/reading-history-session-archive.v1.sql', 'b6a7f0d96adc2ec49dd79da81c32e74ae32a93f962fce80b9e9e881e05120d54'),
      await loadText(catalog, package_, 'literature_library', 'data/reading-history-session-turns.v1.sql', 'd8026b7c5a3a422c5745f6aa0a494c264850a7a817917fa800e73128b38a3d98'),
      await loadText(catalog, package_, 'literature_library', 'data/reading-history-turn-debug.v1.sql', '6dabccc6539f7fc33f3d97b35efd5b3cb448b38aac89dbc1a7f39846e8778e83'),
      await loadText(catalog, package_, 'literature_library', 'data/reading-history-bootstrap-attachments.v1.sql', '15723de47b04405ef1dfc439fb2657d02d2d0e90feb9fbac017b68b9ccf2a0ae'));
  }
}
