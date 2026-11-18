// Original reading_evidence.rs. Two package-owned statements execute on the caller's existing Core guard.
import type {DataCall, DataField, DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {SnapshotEvidenceRow} from '../ai/paper-reading-contracts.mts';
import {SourceReadFailure, type ExplicitReadingEvidence} from '../ai/structured-resource-validation/explicit.mts';
import {PluginDataError, readOnConnection} from '../data-interface/plugin-resources.mts';
import type {Connection} from '../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from './index.mts';
import {AcceptedDataResource} from './data.mts';
export const CAPABILITY_ID = 'literature.reading-evidence';
const TEXT: DataField = {dataType: 'text', nullable: false}, INTEGER: DataField = {dataType: 'integer', nullable: false};
export class ReadingEvidenceResources implements ExplicitReadingEvidence {
  private constructor(private readonly hash: AcceptedDataResource, private readonly rows: AcceptedDataResource) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<ReadingEvidenceResources> {
    const load = (name: string, sha256: string, parameters: DataField[], columns: DataField[]) => AcceptedDataResource.load(catalog, package_, 'literature_library', `data/reading-evidence-${name}.v1.sql`, {id: `literature.reading-evidence.${name}`, version: 1, sha256, access: 'read', parameters, columns});
    return new ReadingEvidenceResources(await load('snapshot-hash', '9fd93259f0cb66e07ac7759be59697ea33c853cbf9a5df428d8fd15e868d5f7d', [TEXT, TEXT], [TEXT]), await load('snapshot-rows', '17bdfcf4e74fe021b781f8bcdb48f8a35266f3e99f4f7c6c8af107a9b8388e6b', [TEXT], [TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT]));
  }
  clone(): ReadingEvidenceResources {return new ReadingEvidenceResources(this.hash.clone(), this.rows.clone());}
  packageKey(): string {return this.hash.packageKey();}
  private static shape(resource: AcceptedDataResource): SourceReadFailure {const error = new PluginDataError('plugin_data_result_incompatible', '冻结来源数据与固定契约不符。', resource.packageKey(), resource.grant().id, 1, 'read'); error.safeCause = 'reading_evidence_data_shape'; return SourceReadFailure.native(error);}
  async snapshotHash(db: Connection, snapshot: string, paper: string): Promise<string | null> {let rows; try {rows = await readOnConnection(db, this.hash, call(this.hash, [{kind: 'text', value: snapshot}, {kind: 'text', value: paper}]), 'firstOptional', ['String']);} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; throw SourceReadFailure.native(cause);} const row = rows.rows[0]; if (row === undefined) return null; if (row.length !== 1 || row[0]?.kind !== 'text') throw ReadingEvidenceResources.shape(this.hash); return row[0].value;}
  async snapshotEvidenceRows(db: Connection, snapshot: string): Promise<readonly SnapshotEvidenceRow[]> {let rows; try {rows = await readOnConnection(db, this.rows, call(this.rows, [{kind: 'text', value: snapshot}]), 'all', ['String', 'String', 'String', 'I64', 'String', 'String']);} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; throw SourceReadFailure.native(cause);} return rows.rows.map(row => {if (row.length !== 6 || row[0]?.kind !== 'text' || row[1]?.kind !== 'text' || row[2]?.kind !== 'text' || row[3]?.kind !== 'integer' || row[4]?.kind !== 'text' || row[5]?.kind !== 'text') throw ReadingEvidenceResources.shape(this.rows); return [row[0].value, row[1].value, row[2].value, row[3].value, row[4].value, row[5].value] as const;});}
}
function call(resource: AcceptedDataResource, arguments_: DataValue[]): DataCall {return {id: resource.grant().id, version: 1, arguments: arguments_};}
