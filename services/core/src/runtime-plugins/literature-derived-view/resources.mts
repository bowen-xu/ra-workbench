// Original literature_derived_view/resources.rs. Fixed SQL bytes stay in the selected package.
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {loadText} from '../data.mts';
export const ASSETS: readonly (readonly [string,string,string])[] = [
  [
    "ids",
    "derived-view-ids.v1.sql",
    "814fdf544c99c1de193dd9e173ba50a68fa6e86953df00a0dfc0ae905fe40069"
  ],
  [
    "insert",
    "derived-view-insert.v1.sql",
    "6f7429f043d94e738e6e46b96548217508c5ba116638ac430c9a7b514ce176ce"
  ],
  [
    "header",
    "derived-view-header.v1.sql",
    "f778b525c34600c30950d5bb5a7c0faf05f043a1f6300702327af67626d4623f"
  ],
  [
    "update",
    "derived-view-update.v1.sql",
    "604cdc3642d2baef90d831845b7b4aee601fc9d62eae71daa7523bc270aa9f3b"
  ],
  [
    "revision",
    "derived-view-revision.v1.sql",
    "31227960462c069acd3446cfce0dcfeefaea9821317d6f3ed8a776017448836a"
  ],
  [
    "view",
    "derived-view-view.v1.sql",
    "8f6d105a4e3d76da6de36f9d216ed5d8eefdeb4a883a920bd3909d374e1536cd"
  ],
  [
    "input-snapshot",
    "derived-view-input-snapshot.v1.sql",
    "f71f9c15f165e0b24845760fed2421310f22b4f6ed24a7808827f24a06ed18a5"
  ]
];
export class DerivedSql {
  private constructor(private readonly statements: ReadonlyMap<string,string>) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<DerivedSql> {const statements=new Map<string,string>();for(const[key,name,hash]of ASSETS)statements.set(key,await loadText(catalog,package_,'literature_library',`data/${name}`,hash));return new DerivedSql(statements);}
  get(key:string):string {const sql=this.statements.get(key);if(sql===undefined)throw new Error('fixed derived-view statement');return sql.replace(/\n+$/u,'');}
}
