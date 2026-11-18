// Original core/runtime_plugins/writing_projects/files/catalog_query/resources.rs, Workbench c54f796.
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../../../index.mts';
import {loadText} from '../../../data.mts';
import {catalogSearchSql} from '@research-assistant/note-query';
import {queryOrderAssetKey,type QueryPlan} from '@research-assistant/workbench-backend-sdk/writing-catalog-query';
import {ASSETS} from './grants.mts';
export class QuerySql {
  private constructor(private readonly statements:ReadonlyMap<string,string>){}
  static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage):Promise<QuerySql>{const statements=new Map<string,string>();for(const [name,hash] of ASSETS)statements.set(name,await loadText(catalog,package_,'writing_projects',`data/${name}`,hash));return new QuerySql(statements);}
  get(name:string):string{const value=this.statements.get(name);if(value===undefined)throw new Error('reviewed fixed catalog asset');return value.replace(/\n+$/u,'');}
  scoped(kind:string,search:boolean):string{return this.get(`catalog-query-${kind}-${search?'all':'status'}.v1.sql`);}
  items(plan:QueryPlan):string{const search=plan.terms.length>0,after=plan.cursor.kind==='ready',result=this.get(`catalog-query-${search?'search':'browse'}-${queryOrderAssetKey(plan.order)}-${after?1:0}.v1.sql`);if(!search)return result;return catalogSearchSql({scanBody:this.get('catalog-query-scan-body.v1.sql'),scanMetadata:this.get('catalog-query-scan-metadata.v1.sql'),ftsBody:this.get('catalog-query-fts-body.v1.sql'),ftsMetadata:this.get('catalog-query-fts-metadata.v1.sql'),result},plan.terms.map(term=>term.scan));}
}
