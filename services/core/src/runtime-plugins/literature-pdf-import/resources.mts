// Original literature_pdf_import/resources.rs, Workbench c54f796. Fixed grants retain the caller's transaction and conversion order.
import {isDeepStrictEqual} from 'node:util';
import type {DataAccess, DataCall, DataField, DataRows, DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {readOnConnection, readOnConnectionInOrder, readOnConnectionMapped, writeIn, writeOnConnection, field, sqlFailure, PluginDataError, type RowPolicy, type ColumnCodec} from '../../data-interface/plugin-resources.mts';
import type {Connection} from '../../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
import {FORGETS, SPECS, TAKEBACK_SPECS} from './resources/specs.mts';
export const TEXT: DataField = {dataType: 'text', nullable: false}, OPTIONAL_TEXT: DataField = {dataType: 'text', nullable: true}, INTEGER: DataField = {dataType: 'integer', nullable: false}, OPTIONAL_INTEGER: DataField = {dataType: 'integer', nullable: true}, REAL: DataField = {dataType: 'real', nullable: false};
interface Spec {readonly key: string; readonly sha256: string; readonly access: DataAccess; readonly parameters: readonly DataField[]; readonly columns: readonly DataField[]}
const ID = 'literature.pdf-import.';
const file = (key: string): string => 'data/pdf-import-' + key + '.v1.sql';
export class PdfImportResources {
  private constructor(private readonly key: string, private readonly statements: ReadonlyMap<string, AcceptedDataResource>) {}
  /** `specs` selects the fixed grants this instance holds. */
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage, specs: readonly Spec[] = SPECS): Promise<PdfImportResources> {const statements = new Map<string, AcceptedDataResource>(); for (const spec of specs) statements.set(spec.key, await AcceptedDataResource.load(catalog, package_, undefined, file(spec.key), {id: ID + spec.key, version: 1, sha256: spec.sha256, access: spec.access, parameters: [...spec.parameters], columns: [...spec.columns]})); return new PdfImportResources(package_.packageKey, statements);}
  clone(): PdfImportResources {return new PdfImportResources(this.key, new Map([...this.statements].map(([key, value]) => [key, value.clone()])));}
  packageKey(): string {return this.key;}
  resource(key: string): AcceptedDataResource {const resource = this.statements.get(key); if (resource === undefined) {const cause = new PluginDataError('plugin_data_resource_unavailable', 'PDF导入固定资源不可用。', this.key, ID + key, 1, 'resource'); cause.safeCause = 'pdf_import_resource_not_granted'; throw cause;} return resource;}
  read(db: Connection, key: string, arguments_: DataValue[], policy: RowPolicy, codecs: readonly ColumnCodec[]): Promise<DataRows> {const resource = this.resource(key); return readOnConnection(db, resource, call(resource, arguments_), policy, codecs);}
  writeIn(tx: Connection, key: string, arguments_: DataValue[]): Promise<bigint> {const resource = this.resource(key); return writeIn(tx, resource, call(resource, arguments_));}
  write(db: Connection, key: string, arguments_: DataValue[]): Promise<bigint> {const resource = this.resource(key); return writeOnConnection(db, resource, call(resource, arguments_));}
}
export const call = (resource: AcceptedDataResource, arguments_: DataValue[]): DataCall => ({id: resource.grant().id, version: resource.grant().version, arguments: arguments_});
export interface ImportRollback {
  /** True while an owner still refers to the item; the item then stays. */
  referred(db: Connection, item: DataValue): Promise<boolean>;
  /** Removes what owners keep only for the item, in the caller's transaction. */
  forget(tx: Connection, item: DataValue): Promise<void>;
}
/** The owners' statements, granted by the package that owns the item. Only the
 * production wiring loads them; a fixture supplies its own `ImportRollback`. */
export class PackageImportRollback implements ImportRollback {
  private constructor(private readonly statements: PdfImportResources) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<PackageImportRollback> {return new PackageImportRollback(await PdfImportResources.load(catalog, package_, TAKEBACK_SPECS));}
  async referred(db: Connection, item: DataValue): Promise<boolean> {
    let referred = false;
    for (const key of ['referred', 'referred-evidence']) {
      const rows = await this.statements.read(db, key, [item], 'firstRequired', ['Bool']), cell = rows.rows[0]?.[0];
      if (cell?.kind !== 'integer') throw new Error('PDF_IMPORT_REFERRED_SHAPE');
      referred = referred || cell.value !== 0n;
    }
    return referred;
  }
  async forget(tx: Connection, item: DataValue): Promise<void> {for (const key of FORGETS) await this.statements.writeIn(tx, key, [item]);}
}
