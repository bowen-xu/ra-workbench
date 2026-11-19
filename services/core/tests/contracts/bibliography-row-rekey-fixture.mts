/** Fixed original public SQL resources only; no private plugin policy. Tests verify all bytes against Core ASSETS. */
export const statements:Readonly<Record<string,string>>={
  "project-bibliography-entry-base.v1.sql": "select base_key from manuscript_citation_key_bases where manuscript_id=?1 and reference_id=?2\n",
  "project-bibliography-entry-library-snapshot.v1.sql": "select library_snapshot_json from manuscript_bibliography_entries where id=?1\n",
  "project-bibliography-entry-members.v1.sql": "select relative_path from manuscript_bibliography_members where manuscript_id=?1 and entry_id=?2 order by relative_path\n",
  "project-bibliography-entry-rows.v1.sql": "select id,citation_key,original_key,original_bibtex,bibtex_entry,imported_draft_json,literature_item_id\n        from manuscript_bibliography_entries where manuscript_id=?1 order by citation_key\n",
  "project-bibliography-entry-support.v1.sql": "select support_content from manuscript_bibliography_files where manuscript_id=?1\n",
  "project-bibliography-rekey-base.v1.sql": "insert into manuscript_citation_key_bases values (?1,?2,?3) on conflict(manuscript_id,reference_id) do update set base_key=excluded.base_key\n",
  "project-bibliography-rekey-bindings-records.v1.sql": "select source_item_id,citation_key,bibtex_entry from citation_bindings where manuscript_id=?1\n",
  "project-bibliography-rekey-bindings-temporary.v1.sql": "update citation_bindings set citation_key=?3 where manuscript_id=?1 and source_item_id=?2\n",
  "project-bibliography-rekey-bindings-update.v1.sql": "update citation_bindings set citation_key=?3,bibtex_entry=?4 where manuscript_id=?1 and source_item_id=?2\n",
  "project-bibliography-rekey-checkpoint-update.v1.sql": "update writing_document_checkpoints set revision=revision+1,checkpoint_json=?3 where manuscript_id=?1 and relative_path=?2\n",
  "project-bibliography-rekey-entries-records.v1.sql": "select id,citation_key,bibtex_entry from manuscript_bibliography_entries where manuscript_id=?1\n",
  "project-bibliography-rekey-entries-temporary.v1.sql": "update manuscript_bibliography_entries set citation_key=?3 where manuscript_id=?1 and id=?2\n",
  "project-bibliography-rekey-entries-update.v1.sql": "update manuscript_bibliography_entries set citation_key=?3,bibtex_entry=?4 where manuscript_id=?1 and id=?2\n",
  "project-bibliography-rekey-writes.v1.sql": "insert into manuscript_citation_key_writes values (?1,?2) on conflict(manuscript_id) do update set payload_json=excluded.payload_json\n",
  "project-checkpoint-read.v1.sql": "select revision, checkpoint_json from writing_document_checkpoints\n         where manuscript_id = ?1 and relative_path = ?2\n",
  "project-citation-bindings.v1.sql": "select manuscript_id, source_item_id, citation_key, bibtex_entry, state,\n                pinned_at, updated_at\n         from citation_bindings where manuscript_id = ?1\n         order by citation_key collate binary\n"
};
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import type {TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {ASSETS} from '../../src/runtime-plugins/writing-projects/files/bibliography/grants.mts';
import type {EntrySql} from '../../src/runtime-plugins/writing-projects/files/bibliography-entries.mts';
import type {RekeySql} from '../../src/runtime-plugins/writing-projects/files/bibliography-rekey.mts';
import {DocumentCheckpointSerde,type DocumentCheckpoint} from '@research-assistant/workbench-backend-sdk/writing-checkpoint';
import type {ManuscriptFile} from '@research-assistant/workbench-backend-sdk/writing-project';
export const manuscriptId='synthetic-manuscript', hash='a'.repeat(64);
export function statement(name:string):string{const value=statements[`project-${name}.v1.sql`];assert.equal(typeof value,'string');if(value===undefined)throw new Error('missing fixture statement');return value;}
export const entrySql:EntrySql={rows:statement('bibliography-entry-rows'),support:statement('bibliography-entry-support'),members:statement('bibliography-entry-members'),base:statement('bibliography-entry-base'),bindings:statement('citation-bindings')};
export const rekeySql:RekeySql={checkpointRead:statement('checkpoint-read'),checkpointUpdate:statement('bibliography-rekey-checkpoint-update'),tables:[
  {records:statement('bibliography-rekey-bindings-records'),temporary:statement('bibliography-rekey-bindings-temporary'),update:statement('bibliography-rekey-bindings-update')},
  {records:statement('bibliography-rekey-entries-records'),temporary:statement('bibliography-rekey-entries-temporary'),update:statement('bibliography-rekey-entries-update')},
],base:statement('bibliography-rekey-base'),writes:statement('bibliography-rekey-writes')};
export const checkpoint:DocumentCheckpoint={schemaVersion:1,manuscriptId,relativePath:'main.tex',version:2n,content:'\\cite{x,y} 改稿',reviewBaseline:'\\cite{x,y} 基线',savedSha256:hash,savedVersion:1n,operations:[],saveIntent:null,editorReceipt:null};
export const files:readonly ManuscriptFile[]=[{manuscriptId,relativePath:'main.tex',kind:'tex',sizeBytes:20n,sha256:hash,modifiedAt:'synthetic-time'},{manuscriptId,relativePath:'ignore.bib',kind:'bib',sizeBytes:0n,sha256:hash,modifiedAt:'synthetic-time'}];
export async function fixture(t:TestContext){
  for(const [name,text]of Object.entries(statements)){const reviewed=ASSETS.find(([asset])=>asset===name);assert.ok(reviewed,name);assert.equal(createHash('sha256').update(text).digest('hex'),reviewed[1],name);}
  const db=await sqlite3.open(':memory:');
  t.after(async()=>{if(db.inTransaction)await db.exec('ROLLBACK');await db.close();});
  await db.exec(`create table manuscript_bibliography_entries(id text primary key,manuscript_id text,citation_key text,original_key text,original_bibtex text,bibtex_entry text,imported_draft_json text,literature_item_id text,library_snapshot_json,unique(manuscript_id,citation_key));
    create table manuscript_bibliography_files(manuscript_id text,support_content text);
    create table manuscript_bibliography_members(manuscript_id text,entry_id text,relative_path text);
    create table manuscript_citation_key_bases(manuscript_id text,reference_id text,base_key text,primary key(manuscript_id,reference_id));
    create table citation_bindings(manuscript_id text,source_item_id text,citation_key text,bibtex_entry text,state text,pinned_at text,updated_at text,unique(manuscript_id,citation_key));
    create table writing_document_checkpoints(manuscript_id text,relative_path text,revision,checkpoint_json text);
    create table manuscript_citation_key_writes(manuscript_id text primary key,payload_json text);`);
  async function seed(imported='{"count":9007199254740993}'){
    await db.run('insert into manuscript_bibliography_entries values(?1,?2,?3,?3,?4,?4,?5,?6,null)',['entry',manuscriptId,'a','@article{a,title={原文}}',imported,'library']);
  }
  async function state(){const mode=db.integerMode;db.configure('integerMode','bigint');try{return {entries:await db.all('select * from manuscript_bibliography_entries'),bindings:await db.all('select * from citation_bindings'),checkpoints:await db.all('select * from writing_document_checkpoints'),bases:await db.all('select * from manuscript_citation_key_bases'),writes:await db.all('select * from manuscript_citation_key_writes')};}finally{db.configure('integerMode',mode);}}
  return {db,seed,state};
}
