/** Original reading_note.rs shared same-ID distinct-owner fixture and request/receipt. */
import {randomUUID} from 'node:crypto';import {mkdir,writeFile} from 'node:fs/promises';import {join} from 'node:path';import {fixture,fixtureWithOwner,withDb,type Fixture} from './fixture.mts';import {insertReadingFixture} from '../../notes/context-fixture.mts';import * as reading from '../../../../src/agent/reading-note-submission.mts';
export {reading};
export async function readingFixture(t:Parameters<typeof fixture>[0]){return addReadingSource(await fixture(t,true));}
export async function managedReadingFixture(t:Parameters<typeof fixture>[0]){return addReadingSource(await fixtureWithOwner(t,true,true));}
async function addReadingSource(f:Fixture){await withDb(f,async db=>{await db.exec('BEGIN');await insertReadingFixture(db,f.page,'My reading interpretation');await db.run("update reading_note_sources set quote_exact='Retained source quote' where block_id=?1",[f.page]);await db.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values (?1,'readingNote',?2)",[f.conversation,f.page]);await db.exec('COMMIT');});return f;}
export function readingRequest(f:Fixture,id:string):reading.PrepareRequest{return{userInput:[],conversationId:f.conversation,requestId:id,text:'Explain this reading note',context:{readingNoteId:f.page,expectedRevision:0n},retrieval:null,model:null,sessionConfig:null,turnConfig:null};}
export function readingReceipt(f:Fixture,id:string):reading.Receipt{return{conversationId:f.conversation,requestId:id,readingNoteId:f.page};}
export function config(f:Fixture,body:string){const root=f.store.agentConfigurationDirectory();return mkdir(join(root,'agent'),{recursive:true}).then(()=>writeFile(join(root,'agent/config.toml'),body));}
export const PROFILES="schema_version = 1\n[profiles.note]\ntext = 'Page instructions'\n[profiles.reading_note]\ntext = 'Reading instructions'\n";
