// Original literature_paper_confirmation/resources.rs. All literal package resource paths and SHA256 pins retained.
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {loadText} from '../data.mts';
import {ConfirmationUnitSql, ConfirmationAnchorSql} from '../literature-reading-units/confirmation.mts';
export class ConfirmationResources {
  private constructor(
    readonly metadata_receipt_exists: string,
    readonly metadata_source: string,
    readonly metadata_clock: string,
    readonly metadata_confirm: string,
    readonly metadata_receipt_insert: string,
    readonly metadata_pending_undo: string,
    readonly metadata_restore: string,
    readonly metadata_undo_insert: string,
    readonly paper_batch: string,
    readonly paper_batch_metadata: string,
    readonly paper_batch_overviews: string,
    readonly paper_batch_for_key: string,
    readonly paper_exists: string,
    readonly paper_batch_insert: string,
    readonly paper_undo_for_key: string,
    readonly paper_remaining_metadata: string,
    readonly paper_undo_insert: string,
    readonly paper_overview_link: string,
    readonly paper_candidate_ids: string,
    readonly paper_remaining_overviews: string,
    readonly units: ConfirmationUnitSql, readonly anchors: ConfirmationAnchorSql) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<ConfirmationResources> {
    return new ConfirmationResources(
      await loadText(catalog, package_, "literature_library", "data/paper-confirmation-metadata-receipt-exists.v1.sql", "dc2f0b06dad7e27a89ce0188c0c330e3d246372908ad457dbed18a0dc91d9528"),
      await loadText(catalog, package_, "literature_library", "data/paper-confirmation-metadata-source.v1.sql", "d883802a8aa6965a0e424924bf4e0df8d8819aae4d45428b15651a804094b0a0"),
      await loadText(catalog, package_, "literature_library", "data/paper-confirmation-metadata-clock.v1.sql", "409dcf8a7bdf8c9c532c60faaea429711800caae842def45ef4ac1520184fa7f"),
      await loadText(catalog, package_, "literature_library", "data/paper-confirmation-metadata-confirm.v1.sql", "4a51d60c3231e08dc5b8a4ead31d56fb09cd2ced0136d2209c283929571ee6cb"),
      await loadText(catalog, package_, "literature_library", "data/paper-confirmation-metadata-receipt-insert.v1.sql", "becbd3945ba06f545d62ef81acc169dd9da4f88efc741a0050f7c0fe9e4171ba"),
      await loadText(catalog, package_, "literature_library", "data/paper-confirmation-metadata-pending-undo.v1.sql", "371d993ad13bbafad856a2058947c185408eb69667ffa7133f6780bd9a3ab5f6"),
      await loadText(catalog, package_, "literature_library", "data/paper-confirmation-metadata-restore.v1.sql", "6bda3a687bf1d78b6e25f0833b09aea243e7a976320d50c1318af4d04e2fc0ba"),
      await loadText(catalog, package_, "literature_library", "data/paper-confirmation-metadata-undo-insert.v1.sql", "c1590274b9f43b650e12dec9e0f75fb5f217f466a163481f00dd65ce47acc21a"),
      await loadText(catalog, package_, "literature_library", "data/paper-confirmation-paper-batch.v1.sql", "3deb0daa420921fbb5e544bfb4f8c29312f8e117f81c6119ba852bf8b708fbfe"),
      await loadText(catalog, package_, "literature_library", "data/paper-confirmation-paper-batch-metadata.v1.sql", "8e1ec334702e7ba92bcdf7a14765d9b9ca8a071ae849d4bd08eb57017f69d5c4"),
      await loadText(catalog, package_, "literature_library", "data/paper-confirmation-paper-batch-overviews.v1.sql", "70151b03c485e5cd52174618ea0b2246b164330b0afad96963cdfcfe22fb23d6"),
      await loadText(catalog, package_, "literature_library", "data/paper-confirmation-paper-batch-for-key.v1.sql", "1c7255bc7b6a78c627a3503233232a982bad21f63aab3b0a7f62cb65b887a8c3"),
      await loadText(catalog, package_, "literature_library", "data/paper-confirmation-paper-exists.v1.sql", "df523d66f199f983cffc0e16c80661e057fbf3e4f9b2113645c1c20bc078fb96"),
      await loadText(catalog, package_, "literature_library", "data/paper-confirmation-paper-batch-insert.v1.sql", "b801a89662d164011212f44177b846ccf6abd4fb5373cd713e896f070e4c8eba"),
      await loadText(catalog, package_, "literature_library", "data/paper-confirmation-paper-undo-for-key.v1.sql", "da2c3d95110f58f3c702c35c74ca981a9b2c1c60e81182f8dd66d6ce76a9aa92"),
      await loadText(catalog, package_, "literature_library", "data/paper-confirmation-paper-remaining-metadata.v1.sql", "d6b161d7de06499aee704b6f7f3e25241e383c5429b65f0237f79e0964dfe220"),
      await loadText(catalog, package_, "literature_library", "data/paper-confirmation-paper-undo-insert.v1.sql", "be072bc374b0ec04fe2c3198381b47ca1e144e5c0c7620b298167714d45488c4"),
      await loadText(catalog, package_, "literature_library", "data/paper-confirmation-paper-overview-link.v1.sql", "fb385826cc8711aa6776507631600e739bc0c7d17f14836d7e9063e67855b372"),
      await loadText(catalog, package_, "literature_library", "data/paper-confirmation-paper-candidate-ids.v1.sql", "9587295cec6d80aab8c3bc60778e133c650741206d39c859de81491eeb79bb8e"),
      await loadText(catalog, package_, "literature_library", "data/paper-confirmation-paper-remaining-overviews.v1.sql", "38fc9ba44d277c47070d7267540bcd8dc7259db0589417538f1ca1c18303ee63"),
      await ConfirmationUnitSql.load(catalog, package_), await ConfirmationAnchorSql.load(catalog, package_));
  }
}
