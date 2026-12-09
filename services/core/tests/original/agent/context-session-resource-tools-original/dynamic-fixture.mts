import type {AppStore} from '../../../../src/storage/app-store.mts';
// Original dynamic.rs literature_note/pdf helpers, actual notes creation transaction and attachment SQL.
import {createPageWithLinkIn} from '../../../../src/notes/index.mts';import {withDb} from './fixture.mts';import {DYNAMIC_SQL as S} from './inventory-sql.mts';
export async function literatureNote(store:AppStore){return withDb(store,async db=>{await db.exec('BEGIN DEFERRED');try{const page=await createPageWithLinkIn(db,{title:'算法整理',parentPageId:null,parentBlockPosition:null},{kind:'paper',id:'paper',labelSnapshot:'paper'},null);await db.exec('COMMIT');return page;}catch(error){await db.exec('ROLLBACK');throw error;}});}
export async function pdf(store:AppStore,id:string){await withDb(store,async db=>{await db.run(S[1],['a'.repeat(64)]);await db.run(S[2],[id,'a'.repeat(64)]);});}
