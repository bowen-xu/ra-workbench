// Original literature_nal_query/resources.rs, Workbench c54f796. Primitive row conversion precedes SDK decode.
import {PluginDataError, RowPolicy, readOnConnection, writeIn} from '../../data-interface/plugin-resources.mts';
import type {Connection} from '../../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
import type {DataAccess, DataCall, DataField, DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {SavePlan, StoredRow} from '@research-assistant/workbench-backend-sdk/nal-query';
import type {QueryCause} from './error.mts';

const T: DataField = {dataType: 'text', nullable: false};
const N: DataField = {dataType: 'text', nullable: true};
const I: DataField = {dataType: 'integer', nullable: false};

export class NalQueryResources {
  private constructor(private readonly read: AcceptedDataResource, private readonly write: AcceptedDataResource) {}

  clone(): NalQueryResources {return new NalQueryResources(this.read.clone(), this.write.clone());}

  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<NalQueryResources> {
    const load = (name: string, sha256: string, access: DataAccess, parameters: readonly DataField[], columns: readonly DataField[]) =>
      AcceptedDataResource.load(catalog, package_, 'literature_library', `data/nal-query-${name}.v1.sql`, {
        id: `literature.nal-query-collections.${name}`, version: 1, sha256, access, parameters, columns,
      });
    return new NalQueryResources(
      await load('read', '4664f7969654a4c47fe5dc166bfb25b3d53179687a80c048cf27e44cbb92c49e', 'read', [], [I, T, N, I]),
      await load('save', '43bf8baa668e43bcad010a92acf41c4c5d0723830a5fe89d905abd70bb90b110', 'write', [T, N, I, I], []),
    );
  }

  packageKey(): string {return this.read.packageKey();}

  /** Preserve query_row's first required row and primitive conversions, without starting a transaction. */
  async readRaw(db: Connection): Promise<StoredRow> {
    let rows;
    try {
      rows = await readOnConnection(db, this.read, call(this.read, []), RowPolicy.FirstRequired,
        ['I64', 'String', 'OptionalString', 'Bool']);
    } catch (cause) {
      if (!(cause instanceof PluginDataError)) throw cause;
      throw {kind: 'data', diagnostic: cause} satisfies QueryCause;
    }
    const invalid = (): QueryCause => {
      const error = new PluginDataError('plugin_data_result_incompatible', '查询集合结果不符合固定列类型。',
        this.packageKey(), this.read.grant().id, 1, 'decode');
      error.safeCause = 'nal_query_row_shape';
      return {kind: 'data', diagnostic: error};
    };
    const row = rows.rows[0];
    if (row === undefined || row.length !== 4) throw invalid();
    const [revision, definitions, cache, legacy] = row;
    if (revision?.kind !== 'integer' || definitions?.kind !== 'text' || legacy?.kind !== 'integer'
      || (cache?.kind !== 'null' && cache?.kind !== 'text')) throw invalid();
    return {
      revision: revision.value, definitionsJson: definitions.value,
      cacheJson: cache.kind === 'null' ? null : cache.value, legacyImported: legacy.value !== 0n,
    };
  }

  async updateIn(db: Connection, plan: SavePlan, revision: bigint): Promise<bigint> {
    try {
      return await writeIn(db, this.write, call(this.write, [
        {kind: 'text', value: plan.definitionsJson},
        plan.cacheJson === null ? {kind: 'null', value: null} : {kind: 'text', value: plan.cacheJson},
        {kind: 'integer', value: plan.legacyImported ? 1n : 0n}, {kind: 'integer', value: revision},
      ]));
    } catch (cause) {
      if (!(cause instanceof PluginDataError)) throw cause;
      throw {kind: 'data', diagnostic: cause} satisfies QueryCause;
    }
  }
}

function call(resource: AcceptedDataResource, arguments_: readonly DataValue[]): DataCall {
  return {id: resource.grant().id, version: resource.grant().version, arguments: arguments_};
}
