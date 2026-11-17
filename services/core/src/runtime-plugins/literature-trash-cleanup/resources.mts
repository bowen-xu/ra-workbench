// Original trash_cleanup/resources.rs. Only fixed Core grants select SQL; no child-provided statements.
import type {DataAccess, DataCall, DataField, DataRows, DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {PluginDataError, readOnConnection, writeIn, type ColumnCodec, type RowPolicy} from '../../data-interface/plugin-resources.mts';
import type {Connection} from '../../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
import {ProblemFailure} from './outcome.mts';
import {specs} from './resources/fixed/index.mts';
import {load as loadOuter} from './resources/outer.mts';
export const TEXT: DataField = {dataType: 'text', nullable: false}, INTEGER: DataField = {dataType: 'integer', nullable: false};
export class TrashCleanupResources {
  private constructor(private readonly statements: ReadonlyMap<string, AcceptedDataResource>) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<TrashCleanupResources> {
    const statements = new Map<string, AcceptedDataResource>();
    for (const spec of specs()) {const resource = await load(catalog, package_, spec.name, spec.sha256, 'write', Array.from({length: spec.arguments}, () => TEXT), []); statements.set(resource.grant().id, resource);}
    await loadOuter(catalog, package_, statements); return new TrashCleanupResources(new Map([...statements].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)))));
  }
  packageKey(): string {const first = this.statements.values().next().value; if (first === undefined) throw new Error('fixed resources are nonempty'); return first.packageKey();}
  resource(name: string): AcceptedDataResource {return this.resourceId('literature.trash-cleanup.' + name);}
  resourceId(id: string): AcceptedDataResource {const resource = this.statements.get(id); if (resource === undefined) throw new ProblemFailure({kind: 'binding'}); return resource;}
  async read(db: Connection, name: string, arguments_: DataValue[], policy: RowPolicy, codecs: readonly ColumnCodec[]): Promise<DataRows> {
    const resource = this.resource(name); try {return await readOnConnection(db, resource, call(resource, arguments_), policy, codecs);} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; throw new ProblemFailure({kind: 'data', diagnostic: cause});}
  }
  async write(tx: Connection, name: string, arguments_: DataValue[]): Promise<bigint> {
    const resource = this.resource(name); try {return await writeIn(tx, resource, call(resource, arguments_));} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; throw new ProblemFailure({kind: 'data', diagnostic: cause});}
  }
  *postSpecs(): Iterable<readonly [string, number | null]> {for (const spec of specs()) if (spec.post) yield [spec.name, spec.parentIndex];}
}
export function call(resource: AcceptedDataResource, arguments_: DataValue[]): DataCall {return {id: resource.grant().id, version: resource.grant().version, arguments: arguments_};}
export function load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage, name: string, sha256: string, access: DataAccess, parameters: DataField[], columns: DataField[]): Promise<AcceptedDataResource> {return AcceptedDataResource.load(catalog, package_, 'literature_library', `data/trash-cleanup-${name}.v1.sql`, {id: `literature.trash-cleanup.${name}`, version: 1, sha256, access, parameters, columns});}
