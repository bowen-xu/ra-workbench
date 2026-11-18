// Original metadata_check/readback.rs: all sixteen SQL projections, exact ValueRef kinds.
import type{AppStore}from'../../../storage/index.mts';
import type{Connection}from'../../../sqlite.mts';
import{type JsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';
import{rustEqual}from'@research-assistant/workbench-backend-sdk/rust-values';
import*as fixture from'./fixture.mts';
const PROJECTIONS:readonly(readonly[string,string])[]=[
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
    "select seq,phase from synthetic_metadata_cli_events order by seq"
  ],
  [
    "notePages",
    "select id,title,parent_page_id,revision,created_at,updated_at from note_pages where id='metadata-cli-core-note'"
  ],
  [
    "noteRevisions",
    "select id,page_id,page_revision,schema_version,document_json,reason,created_at from note_revisions where page_id='metadata-cli-core-note' order by page_revision"
  ],
  [
    "noteLinks",
    "select id,source_page_id,target_kind,target_id,relation_type,target_snapshot_json,created_at from note_links where source_page_id='metadata-cli-core-note' order by id"
  ]
];
async function rows(db:Connection,sql:string):Promise<JsonValue>{const statement=await db.prepare(sql),names=statement.columnNames(),cursor=await statement.query([]),values:JsonValue[]=[];try{for(let row=await cursor.next();row!==null;row=await cursor.next()){const fields:Record<string,JsonValue>={};for(let index=0;index<names.length;index++){const value=row.getRef(index);switch(value.kind){case'Null':fields[names[index]!]=null;break;case'Integer':fields[names[index]!]=value.value;break;case'Real':{const bits=new DataView(new ArrayBuffer(8));bits.setFloat64(0,value.value,true);fields[names[index]!]=bits.getBigUint64(0,true).toString(16).padStart(16,'0');break;}case'Text':fields[names[index]!]=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(value.value);break;case'Blob':throw new Error('unexpected synthetic metadata blob column');}}values.push(fields);}return values;}finally{await cursor.close();await statement.finalize();}}
export async function snapshot(store:AppStore):Promise<Record<string,JsonValue>>{const db=await store.connection();try{const result:Record<string,JsonValue>={};for(const[name,sql]of PROJECTIONS)result[name]=await rows(db.raw,sql);return result;}finally{await db.close();}}
export async function assertNote(store:AppStore,expected:JsonValue):Promise<void>{const document=await fixture.note(store),db=await store.connection();try{if(!rustEqual(document,expected)||!db.raw.isAutocommit())throw new Error('metadata changed the Core note or left its SQL connection unsettled');}finally{await db.close();}}
export async function value<Value>(store:AppStore,sql:string):Promise<Value>{const db=await store.connection();try{const stmt=await db.raw.prepare(sql);try{const row=await stmt.queryRow([]);return row.get(0);}finally{await stmt.finalize();}}finally{await db.close();}}
export async function provenance(store:AppStore,id:string,field:string):Promise<readonly[string,string|null,boolean]>{const db=await store.connection();try{const row=await db.raw.get('select source_kind,source_reference,confirmed_by_user from metadata_provenance where item_id=?1 and field_name=?2',[id,field]);if(!row)throw new Error('Query returned no rows');return[row.source_kind,row.source_reference,row.confirmed_by_user!==0&&row.confirmed_by_user!==0n];}finally{await db.close();}}
export async function candidateState(store:AppStore,id:string):Promise<string>{const db=await store.connection();try{const row=await db.raw.get('select state from metadata_candidates where id=?1',[id]);if(!row)throw new Error('Query returned no rows');return row.state;}finally{await db.close();}}
export async function execute(store:AppStore,sql:string,values:readonly unknown[]=[]):Promise<void>{const db=await store.connection();try{if(values.length)await db.raw.run(sql,values);else await db.raw.exec(sql);}finally{await db.close();}}
