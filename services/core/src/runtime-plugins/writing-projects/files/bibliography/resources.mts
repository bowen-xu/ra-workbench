// Original core/runtime_plugins/writing_projects/files/bibliography/resources.rs, Workbench c54f796.
import type {Connection} from '../../../../storage/connection.mts';
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../../../index.mts';
import {loadText} from '../../../data.mts';
import {Resources} from '../checkpoints.mts';
import {ASSETS} from './grants.mts';
export class Sql {
  private constructor(private readonly statements:ReadonlyMap<string,string>,readonly checkpoints:Resources){}
  static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage):Promise<Sql>{const statements=new Map<string,string>();for(const [name,hash] of ASSETS)statements.set(name,await loadText(catalog,package_,'writing_projects',`data/${name}`,hash));return new Sql(statements,await Resources.load(catalog,package_));}
  get(name:string):string{const value=this.statements.get(name);if(value===undefined)throw new Error('finite reviewed bibliography statement');return value.replace(/\n+$/u,'');}
  async prepare(db:Connection,name:string){const statement=await db.prepare(this.get(name));if(!statement.readonly){await statement.finalize();throw Object.assign(new Error('Invalid query'),{code:'SQLITE_MISUSE'});}return statement;}
}
