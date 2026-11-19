// Original literature_bibliography.rs. Reuse catalog capture and original fixed bibliography statements.
import type {CandidatesQuery} from '@research-assistant/workbench-backend-sdk/catalog/bibliography';
import type {DataCall, DataRows, DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {readOnConnection, field, type ColumnCodec} from '../data-interface/plugin-resources.mts';
import type {Connection} from '../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from './index.mts';
import {AcceptedDataResource} from './data.mts';
import {CatalogResources} from './literature-catalog/data.mts';
const SEARCH_COLUMNS: readonly ColumnCodec[] = ['String', 'String', 'OptionalI32', 'String', 'String', 'String', 'Bool', 'Bool', 'OptionalString'];
export class Resources {
  private constructor(readonly catalog: CatalogResources, readonly key: string, private readonly candidateResources: readonly AcceptedDataResource[], private readonly sourceExistsResource: AcceptedDataResource, private readonly importedKeyResource: AcceptedDataResource, private readonly searchResource: AcceptedDataResource) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<Resources> {
    const candidates: AcceptedDataResource[] = []; for (const [name, sha256] of [['doi', '875bae30b295c5ca58c21553978d811a9e4852294aa0b07c13b641a21c876e22'], ['title', '179ea2689d6257ce348cd00e2a3334bc7c6934778b94969843ddbce90d0757b0'], ['title-fallback', '256f3e4f37dd7958a1e558177d6b45a03cb7fe1f874e8547470c8e6c3369e906']] as const) candidates.push(await AcceptedDataResource.load(catalog, package_, 'literature_library', `data/catalog-bibliography-match-${name}.v1.sql`, {id: `literature.bibliography.match-${name}`, version: 1, sha256, access: 'read', parameters: [field('String')], columns: [field('String')]}));
    const search = await AcceptedDataResource.load(catalog, package_, 'literature_library', 'data/catalog-bibliography-citation-search.v1.sql', {id: 'literature.bibliography.citation-search', version: 1, sha256: 'a3baee37d9328f75cd5acf3b70c340ac2c0688c035d74ca820a55ed61a93f91f', access: 'read', parameters: (['String', 'Bool', 'String', 'String'] as const).map(field), columns: SEARCH_COLUMNS.map(field)});
    const imported = await AcceptedDataResource.load(catalog, package_, 'literature_library', 'data/catalog-bibliography-imported-key.v1.sql', {id: 'literature.bibliography.imported-key', version: 1, sha256: 'e110cd74f694c715dc420b7f5665b27aa12c5f3c449c6dd24841b1881fe1e562', access: 'read', parameters: [field('String')], columns: [field('OptionalString')]});
    const exists = await AcceptedDataResource.load(catalog, package_, 'literature_library', 'data/catalog-bibliography-source-exists.v1.sql', {id: 'literature.bibliography.source-exists', version: 1, sha256: '49a5e125b581b025c4dba15e2470846979bd54b3d5801f7dfecfa41c8d8f83f1', access: 'read', parameters: [field('String')], columns: [field('Bool')]});
    return new Resources(await CatalogResources.load(catalog, package_), package_.packageKey, candidates, exists, imported, search);
  }
  async candidates(db: Connection, query: CandidatesQuery, parameter: string): Promise<string[]> {const resource = this.candidateResources[query === 'doi' ? 0 : query === 'title' ? 1 : 2]; if (resource === undefined) throw new Error('three fixed source queries'); const rows = await readOnConnection(db, resource, call(resource, [text(parameter)]), 'all', ['String']); return rows.rows.map(row => {if (row.length !== 1 || row[0]?.kind !== 'text') throw new Error('read adapter has validated the fixed string codec'); return row[0].value;});}
  async sourceExists(db: Connection, id: string): Promise<boolean> {const rows = await readOnConnection(db, this.sourceExistsResource, call(this.sourceExistsResource, [text(id)]), 'firstRequired', ['Bool']); if (rows.rows.length !== 1 || rows.rows[0]?.length !== 1 || rows.rows[0][0]?.kind !== 'integer') throw new Error('original bool codec'); return rows.rows[0][0].value !== 0n;}
  async importedKey(db: Connection, id: string): Promise<string | null> {const rows = await readOnConnection(db, this.importedKeyResource, call(this.importedKeyResource, [text(id)]), 'firstOptional', ['OptionalString']); const value = rows.rows[0]?.[0]; return value?.kind === 'text' ? value.value : null;}
  search(db: Connection, keys: string, projectOnly: boolean, project: string, needle: string): Promise<DataRows> {return readOnConnection(db, this.searchResource, call(this.searchResource, [text(keys), {kind: 'integer', value: projectOnly ? 1n : 0n}, text(project), text(needle)]), 'all', SEARCH_COLUMNS);}
}
function call(resource: AcceptedDataResource, arguments_: DataValue[]): DataCall {return {id: resource.grant().id, version: 1, arguments: arguments_};}
function text(value: string): DataValue {return {kind: 'text', value};}
