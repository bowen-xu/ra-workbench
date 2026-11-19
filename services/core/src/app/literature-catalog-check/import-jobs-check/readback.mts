import {readObservationRows} from '../sql-observations.mts';
// Original import_jobs_check/readback.rs. Exact 16 SQL projections and typed ValueRef branches.
import type {AppStore} from '../../../storage/index.mts';
import type {Connection} from '../../../storage/connection.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {rustEqual} from '@research-assistant/workbench-backend-sdk/rust-values';
import {requiredRow,readText,readOptionalText,readBoolean,readInteger} from '../../../notes/sql-values.mts';
import * as fixture from './fixture.mts';
const PROJECTIONS=[
  [
    "items",
    "select id,item_type,title,abstract_text,issued_year,container_title,conference_name,proceedings_title,place,volume,issue,pages,url,language,bibtex_key,raw_bibtex,reading_status,archived_at,trashed_at,created_at,updated_at from bibliographic_items order by id"
  ],
  [
    "creators",
    "select id,family_name,given_name,literal_name from creators order by id"
  ],
  [
    "creatorLinks",
    "select item_id,creator_id,role,position from item_creators order by item_id,role,position"
  ],
  [
    "identifiers",
    "select id,item_id,kind,normalized_value,display_value from identifiers order by id"
  ],
  [
    "tags",
    "select id,name from tags order by id"
  ],
  [
    "tagLinks",
    "select item_id,tag_id from item_tags order by item_id,tag_id"
  ],
  [
    "provenance",
    "select item_id,field_name,source_kind,source_reference,confirmed_by_user,updated_at from metadata_provenance order by item_id,field_name"
  ],
  [
    "candidates",
    "select id,item_id,source_kind,source_reference,draft_json,raw_payload,import_result_id,state,created_at,decided_at from metadata_candidates order by id"
  ],
  [
    "results",
    "select id,job_id,input_label,state,item_id,error_code,error_message,raw_input,created_at,updated_at from import_results order by id"
  ],
  [
    "jobs",
    "select id,state,source_kind,total_count,completed_count,cancellation_requested,created_at,updated_at from import_jobs order by id"
  ],
  [
    "fts",
    "select item_id,title,creators,identifiers,tags,full_text from literature_search order by item_id"
  ],
  [
    "duplicates",
    "select id,left_item_id,right_item_id,reason,confidence,decision,created_at from duplicate_candidates order by id"
  ],
  [
    "events",
    "select seq,phase from synthetic_import_jobs_cli_events order by seq"
  ],
  [
    "notePages",
    "select id,title,parent_page_id,revision,created_at,updated_at from note_pages where id='import-jobs-cli-core-note'"
  ],
  [
    "noteRevisions",
    "select id,page_id,page_revision,schema_version,document_json,reason,created_at from note_revisions where page_id='import-jobs-cli-core-note' order by page_revision"
  ],
  [
    "noteLinks",
    "select id,source_page_id,target_kind,target_id,relation_type,target_snapshot_json,created_at from note_links where source_page_id='import-jobs-cli-core-note' order by id"
  ]
] as const;
async function rows(db:Connection,sql:string):Promise<Record<string,JsonValue>[]>{return readObservationRows(db,sql,{real:'bits',blob:'reject',unexpected:'unexpected synthetic import-jobs blob column'});}

export async function snapshot(store:AppStore){const db=await store.connection();try{const result:Record<string,JsonValue>={};for(const[name,sql]of PROJECTIONS)result[name]=await rows(db.raw,sql);return result;}finally{await db.close();}}
export async function assertNote(store:AppStore,expected:JsonValue){const same=rustEqual(await fixture.note(store),expected),db=await store.connection();try{if(!same||db.raw.inTransaction)throw new Error('import jobs changed the Core note or left its SQL connection unsettled');}finally{await db.close();}}

export async function value(store:AppStore,sql:string){const db=await store.connection();try{const row=await requiredRow(db.raw,sql,[]);return readInteger(row,Object.keys(row)[0]!);}finally{await db.close();}}
export async function provenance(store:AppStore,id:string,field:string):Promise<readonly[string,string|null,boolean]>{const db=await store.connection();try{const row=await requiredRow(db.raw,'select source_kind,source_reference,confirmed_by_user from metadata_provenance where item_id=?1 and field_name=?2',[id,field]);return[readText(row,'source_kind'),readOptionalText(row,'source_reference'),readBoolean(row,'confirmed_by_user')];}finally{await db.close();}}
