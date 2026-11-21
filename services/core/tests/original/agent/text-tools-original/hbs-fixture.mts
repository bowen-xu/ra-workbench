// Original note_review/hbs.rs private active reader, exposed only to its original tests.
import type {Connection} from '../../../../src/storage/connection.mts';
import {TEXT_SQL} from '../../../../src/agent/text-tools/original-sql.mts';
import {PendingNoteSerde,type PendingNote} from '../../../../src/agent/text-tools/note/storage.mts';
export async function active(db:Connection,page:string):Promise<[string,string,PendingNote][]> {return(await db.all(TEXT_SQL['note_review/hbs.rs:active'][0],[page])).map(row=>[String(row.conversation_id),String(row.proposal_id),PendingNoteSerde.decode(Buffer.from(String(row.candidate_json)))]);}
