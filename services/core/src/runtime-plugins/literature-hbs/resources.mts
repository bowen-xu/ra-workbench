// Original literature_hbs/resources.rs. Fixed package resource identity; Core executes on caller's connection.
import type {Connection} from '../../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
import {ReadingEvidenceResources} from '../reading-evidence.mts';
import {SourceReadFailure} from '../../ai/structured-resource-validation/explicit.mts';
import {PluginDataError, readOnConnection} from '../../data-interface/plugin-resources.mts';
export class HbsReadingEvidenceResources {
  private constructor(private readonly explicit: ReadingEvidenceResources, private readonly latest: AcceptedDataResource) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<HbsReadingEvidenceResources> {
    const explicit = await ReadingEvidenceResources.load(catalog, package_), text = {dataType: 'text', nullable: false} as const;
    const latest = await AcceptedDataResource.load(catalog, package_, 'literature_library', 'data/reading-evidence-validation-latest.v1.sql', {id: 'literature.reading-evidence.validation-latest', version: 1, sha256: 'bfc8196efd5310654731f39829cf65e00c1d1eeba62225263923b65e17815e84', access: 'read', parameters: [text], columns: [text]});
    return new HbsReadingEvidenceResources(explicit, latest);
  }
  packageKey(): string {return this.explicit.packageKey();}
  snapshotHash(db: Connection, snapshot: string, paper: string) {return this.explicit.snapshotHash(db, snapshot, paper);}
  snapshotEvidenceRows(db: Connection, snapshot: string) {return this.explicit.snapshotEvidenceRows(db, snapshot);}
  async validationLatestSnapshot(db: Connection, paper: string): Promise<string | null> {
    let rows; try {rows = await readOnConnection(db, this.latest, {id: this.latest.grant().id, version: 1, arguments: [{kind: 'text', value: paper}]}, 'firstOptional', ['String']);} catch (cause) {if (cause instanceof PluginDataError) throw SourceReadFailure.native(cause); throw cause;}
    const row = rows.rows[0]; if (row === undefined) return null; if (row.length === 1 && row[0]?.kind === 'text') return row[0].value;
    const error = new PluginDataError('plugin_data_result_incompatible', '冻结来源数据与固定契约不符。', this.packageKey(), this.latest.grant().id, 1, 'read'); error.safeCause = 'reading_evidence_data_shape'; throw SourceReadFailure.native(error);
  }
}
