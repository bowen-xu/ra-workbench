/** Original attachment_check/readback.rs: 24 fixed projections and exact stored bytes. */
import{createHash}from'node:crypto';import type{AppStore}from'../../../storage/index.mts';import type{JsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';import{StoredObjectRead}from'../../../content/stored-read.mts';
const PROJECTIONS=[
  [
    "items",
    "select id,item_type,title,abstract_text,issued_year,container_title,conference_name,proceedings_title,place,volume,issue,pages,url,language,bibtex_key,raw_bibtex,reading_status,archived_at,trashed_at,created_at,updated_at from bibliographic_items order by id"
  ],
  [
    "attachments",
    "select id,item_id,content_sha256,display_name,source_path,created_at from attachments order by id"
  ],
  [
    "content",
    "select sha256,relative_path,mime_type,byte_size,created_at from content_objects order by sha256"
  ],
  [
    "duplicates",
    "select id,left_item_id,right_item_id,reason,confidence,decision,created_at from duplicate_candidates order by id"
  ],
  [
    "positions",
    "select item_id,attachment_id,page_index,zoom,view_state_json,updated_at from reading_states order by attachment_id"
  ],
  [
    "pages",
    "select attachment_id,page_index,page_text,indexed_at from attachment_page_texts order by attachment_id,page_index"
  ],
  [
    "indexJobs",
    "select attachment_id,state,page_count,error_message,updated_at from full_text_index_jobs order by attachment_id"
  ],
  [
    "fts",
    "select item_id,title,creators,identifiers,tags,full_text from literature_search order by item_id"
  ],
  [
    "anchors",
    "select id,item_id,attachment_id,content_sha256,selector_version,page_index,page_label,rects_json,quote_exact,quote_prefix,quote_suffix,selector_json,created_at from source_anchors order by id"
  ],
  [
    "contexts",
    "select id,paper_id,context_hash,context_schema_version,created_at from paper_context_snapshots order by id"
  ],
  [
    "contextAttachments",
    "select snapshot_id,ordinal,attachment_id,content_sha256,parse_run_id from paper_context_attachments order by snapshot_id,ordinal"
  ],
  [
    "parses",
    "select id,item_id,attachment_id,content_sha256,service_base_url,docling_status,parse_status,raw_response,created_at,finished_at from docling_parse_runs order by id"
  ],
  [
    "jobs",
    "select id,state,source_kind,total_count,completed_count,cancellation_requested,created_at,updated_at from import_jobs order by id"
  ],
  [
    "results",
    "select id,job_id,input_label,state,item_id,error_code,error_message,raw_input,created_at,updated_at from import_results order by job_id,id"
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
    "notePages",
    "select id,title,parent_page_id,revision,created_at,updated_at from note_pages where id='attachment-cli-core-note'"
  ],
  [
    "noteRevisions",
    "select id,page_id,page_revision,schema_version,document_json,reason,created_at from note_revisions where page_id='attachment-cli-core-note' order by page_revision"
  ],
  [
    "noteLinks",
    "select id,source_page_id,target_kind,target_id,relation_type,target_snapshot_json,created_at from note_links where source_page_id='attachment-cli-core-note' order by id"
  ],
  [
    "noteBlocks",
    "select id,scope_kind,page_id,parent_block_id,position,block_type,props_json,content_json,plain_text,schema_version,revision,status,is_favorite,created_at,updated_at from note_blocks where page_id='attachment-cli-core-note' order by id"
  ]
] as const;
export async function rows(store:AppStore,sql:string):Promise<JsonValue>{const db=await store.connection();try{const statement=await db.raw.prepare(sql),names=Array.from({length:statement.columnCount()},(_,index)=>statement.columnName(index)),cursor=await statement.query([]),out:JsonValue[]=[];try{for(;;){const row=await cursor.next();if(row===null)break;const fields:Record<string,JsonValue>={};for(let index=0;index<names.length;index++){const value=row.getRef(index);switch(value.kind){case'Null':fields[names[index]]=null;break;case'Integer':fields[names[index]]=value.value;break;case'Real':{const bytes=new DataView(new ArrayBuffer(8));bytes.setFloat64(0,value.value,false);fields[names[index]]=bytes.getBigUint64(0,false).toString(16).padStart(16,'0');break;}case'Text':fields[names[index]]=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(value.value);break;case'Blob':throw new Error('unexpected synthetic attachment blob column');}}out.push(fields);}return out;}finally{await cursor.close();await statement.finalize();}}finally{await db.close();}}
export async function snapshot(store:AppStore):Promise<Record<string,JsonValue>>{const values:Record<string,JsonValue>={};for(const[key,sql]of PROJECTIONS)values[key]=await rows(store,sql);return values;}
export function protectedRows(value:Record<string,JsonValue>):JsonValue{const out:Record<string,JsonValue>={};for(const key of['notePages','noteRevisions','noteLinks','noteBlocks']){if(!(key in value))throw new Error('missing protected attachment projection');out[key]=structuredClone(value[key]);}return out;}
export async function files(store:AppStore):Promise<JsonValue>{const db=await store.connection();let objects:readonly(readonly[string,string,bigint])[];try{const statement=await db.raw.prepare('select sha256,relative_path,byte_size from content_objects order by sha256');try{objects=(await statement.queryMap([],row=>[row.get(0),row.get(1),row.get(2)] as const)).collect();}finally{await statement.finalize();}}finally{await db.close();}const out:JsonValue[]=[];for(const[sha,relative,size]of objects){const bytes=await(await StoredObjectRead.resolve(store.contentDirectory(),relative)).read(),actual=createHash('sha256').update(bytes).digest('hex');if(actual!==sha||BigInt(bytes.length)!==size)throw new Error('actual object bytes differ from original Core identity');out.push({sha256:sha,relativePath:relative,byteSize:size,actualSha256:actual});}return out;}
