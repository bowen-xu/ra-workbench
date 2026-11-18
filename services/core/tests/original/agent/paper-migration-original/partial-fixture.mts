// Original repeated 35-turn transaction in partial_resume.rs; one real connection guard owns the whole transaction.
import type {Fixture} from './retry-fixture.mts';import {withSql} from './fixture.mts';import {PARTIAL_SQL as S} from './retry-sql.mts';
export async function addTurns(f:Fixture){await withSql(f.store,async db=>{await db.exec('BEGIN DEFERRED');try{for(let ordinal=1;ordinal<36;ordinal++)await db.run(S[14],[`legacy-turn-${ordinal}`,BigInt(ordinal)]);await db.exec('COMMIT');}catch(error){await db.exec('ROLLBACK');throw error;}});}
