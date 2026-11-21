// Original literature_evidence/resources.rs. Only fixed exact-hash resources; cfgtest for_test is deferred.
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../index.mts';
import {loadText} from '../data.mts';
export const ASSETS=[
  [
    "claims",
    "evidence-read-claims.v1.sql",
    "8e15adc6e35150b2ca5c8296567d8d32ca56b2a37a662c2a6f19e2faa993ad33"
  ],
  [
    "source",
    "evidence-read-source.v1.sql",
    "e995ba215a620a7ceb895d45606e7b6d7c1921f7fcdd67f03f8b7a77d7743be3"
  ],
  [
    "sources",
    "evidence-read-sources.v1.sql",
    "eaba5530816a93c91aa355a9d6a64d96faec3abeaade1d06f8d346f2a7bb601f"
  ],
  [
    "links",
    "evidence-read-links.v1.sql",
    "1fffd1c60cb1d8a4b1751fb69e61b964d5eaf15fc60780a91ba68e6969712e3e"
  ]
] as const;
export class EvidenceReadSql{
 private constructor(private readonly statements:ReadonlyMap<string,string>){}
 static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage){const statements=new Map<string,string>();for(const[key,name,hash]of ASSETS)statements.set(key,await loadText(catalog,package_,'literature_library','data/'+name,hash));return new EvidenceReadSql(statements);}
 get(key:string){const value=this.statements.get(key);if(value===undefined)throw new Error('fixed evidence read');return value.replace(/\n+$/u,'');}
}
