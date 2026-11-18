// Original dynamic.rs literature_note/pdf helpers, actual notes creation transaction and attachment SQL.
import {createPageWithPaper} from '../../../../src/notes/index.mts';import {withDb} from './fixture.mts';import {DYNAMIC_SQL as S} from './inventory-sql.mts';
export async function literatureNote(store){return withDb(store,async db=>{await db.exec('BEGIN DEFERRED');try{const page=await createPageWithPaper(db,{title:'算法整理',parentPageId:null,parentBlockPosition:null},'paper',null);await db.exec('COMMIT');return page;}catch(error){await db.exec('ROLLBACK');throw error;}});}
export async function pdf(store,id:string){await withDb(store,async db=>{await db.run(S[1],['a'.repeat(64)]);await db.run(S[2],[id,'a'.repeat(64)]);});}
