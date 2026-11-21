// Original literature_claims/resources.rs. Only fixed exact-hash resources; cfgtest for_test is deferred.
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../index.mts';
import {loadText} from '../data.mts';
import {EvidenceReadSql} from '../literature-evidence/resources.mts';
export const ASSETS=[
  [
    "claim",
    "evidence-write-claim.v1.sql",
    "94c41d22dfd850628f56cf4274d14e77970c8735736269a83b574d819f83c83e"
  ],
  [
    "revision",
    "evidence-write-revision.v1.sql",
    "86c635874cd1bfe5cfe6124d343dd66a0f1545b77923bd011c2293c28e8b7cee"
  ],
  [
    "update",
    "evidence-write-update.v1.sql",
    "f4abd031ffdb06e925fc879045bf5db72aff67584e2112752c71f56718c58624"
  ],
  [
    "insert",
    "evidence-write-insert.v1.sql",
    "ce693af857b843b6c632fb0836493525c5516fd632798cac22e28112d80997c7"
  ],
  [
    "history",
    "evidence-write-history.v1.sql",
    "9113a4efe5a3cc5f07a6fb92edac17d54c75e862ae489faa647128e37bc7a44f"
  ],
  [
    "link-upsert",
    "evidence-write-link-upsert.v1.sql",
    "9bff8cf2a62b1a199da2227eed2cd96ad691e95b9b074e1abf23cae89532fe65"
  ],
  [
    "link-lookup",
    "evidence-write-link-lookup.v1.sql",
    "a82983c7da7860f99c8f6b8cab1c44182770b6241977c92e409f960c9bb91829"
  ]
] as const;
export class ClaimsSql{
 private constructor(private readonly statements:ReadonlyMap<string,string>,readonly reads:EvidenceReadSql){}
 static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage){const statements=new Map<string,string>();for(const[key,name,hash]of ASSETS)statements.set(key,await loadText(catalog,package_,'literature_library','data/'+name,hash));return new ClaimsSql(statements,await EvidenceReadSql.load(catalog,package_));}
 get(key:string){const value=this.statements.get(key);if(value===undefined)throw new Error('fixed claim statement');return value.replace(/\n+$/u,'');}
}
