// Original lifecycle_check/readback.rs: fifteen exact ValueRef projections.
import type{AppStore}from'../../../storage/index.mts';import type{Connection}from'../../../sqlite.mts';import{type JsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';import{rustEqual}from'@research-assistant/workbench-backend-sdk/rust-values';import*as fixture from'./fixture.mts';
const PROJECTIONS:readonly(readonly[string,string])[]=[
  [
    "items",
    "select id,item_type,title,archived_at,trashed_at,created_at,updated_at from bibliographic_items where id like 'lifecycle-%' order by id"
  ],
  [
    "projects",
    "select id,title,summary,created_at from research_projects where id like 'lifecycle-%' order by id"
  ],
  [
    "projectItems",
    "select project_id,item_id,added_at from project_items where item_id like 'lifecycle-%' order by project_id,item_id"
  ],
  [
    "attachments",
    "select id,item_id,content_sha256,display_name,created_at from attachments where id='lifecycle-attachment'"
  ],
  [
    "anchors",
    "select id,item_id,attachment_id,content_sha256,page_index,quote_exact,created_at from source_anchors where id='lifecycle-anchor'"
  ],
  [
    "readingStates",
    "select item_id,attachment_id,page_index,zoom as zoomBits,updated_at from reading_states where item_id='lifecycle-main'"
  ],
  [
    "identifiers",
    "select id,item_id,kind,normalized_value,display_value from identifiers where id='lifecycle-doi'"
  ],
  [
    "itemTags",
    "select item_id,tag_id from item_tags where item_id='lifecycle-main' order by tag_id"
  ],
  [
    "provenance",
    "select item_id,field_name,source_kind,updated_at from metadata_provenance where item_id='lifecycle-main' order by field_name"
  ],
  [
    "search",
    "select item_id,title from literature_search where item_id like 'lifecycle-%' order by item_id"
  ],
  [
    "notePages",
    "select id,title,document_title,status,revision,schema_version,created_at,updated_at,trashed_at from note_pages where id='lifecycle-core-note'"
  ],
  [
    "noteBlocks",
    "select id,page_id,parent_block_id,position,block_type,props_json,content_json,plain_text,revision,status,created_at,updated_at from note_blocks where page_id='lifecycle-core-note' order by id"
  ],
  [
    "noteRevisions",
    "select id,page_id,page_revision,schema_version,document_json,reason,created_at from note_revisions where page_id='lifecycle-core-note' order by page_revision"
  ],
  [
    "noteLinks",
    "select id,source_page_id,target_kind,target_id,relation_type,target_snapshot_json,created_at from note_links where source_page_id='lifecycle-core-note' order by id"
  ],
  [
    "effects",
    "select rowid,item_id,kind from synthetic_lifecycle_effects order by rowid"
  ]
];
async function rows(db:Connection,sql:string):Promise<JsonValue>{const statement=await db.prepare(sql),names=statement.columnNames(),cursor=await statement.query([]),values:JsonValue[]=[];try{for(let row=await cursor.next();row!==null;row=await cursor.next()){const fields:Record<string,JsonValue>={};for(let index=0;index<names.length;index++){const value=row.getRef(index);switch(value.kind){case'Null':fields[names[index]!]=null;break;case'Integer':fields[names[index]!]=value.value;break;case'Real':{const bits=new DataView(new ArrayBuffer(8));bits.setFloat64(0,value.value,true);fields[names[index]!]=bits.getBigUint64(0,true).toString(16).padStart(16,'0');break;}case'Text':fields[names[index]!]=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(value.value);break;case'Blob':throw new Error('unexpected synthetic lifecycle snapshot column');}}values.push(fields);}return values;}finally{await cursor.close();await statement.finalize();}}
export async function snapshot(store:AppStore):Promise<Record<string,JsonValue>>{const db=await store.connection();try{const result:Record<string,JsonValue>={};for(const[name,sql]of PROJECTIONS)result[name]=await rows(db.raw,sql);return result;}finally{await db.close();}}

export async function assertNote(store:AppStore,expected:JsonValue):Promise<void>{if(!rustEqual(await fixture.note(store),expected))throw new Error('lifecycle changed the Core note or left SQL unsettled');const db=await store.connection();try{if(!db.raw.isAutocommit())throw new Error('lifecycle changed the Core note or left SQL unsettled');}finally{await db.close();}}
export async function item(store:AppStore,id:string,archived:boolean,trashed:boolean):Promise<void>{const db=await store.connection();try{const row=await db.raw.get('select archived_at,trashed_at from bibliographic_items where id=?1',[id]);if(!row)throw new Error('Query returned no rows');if((row.archived_at!==null)!==archived||(row.trashed_at!==null)!==trashed)throw new Error('actual lifecycle nullable state differs from its original operation');}finally{await db.close();}}
export function protectedRows(snapshot:JsonValue):JsonValue{if(!snapshot||typeof snapshot!=='object'||Array.isArray(snapshot))throw new Error('lifecycle snapshot is not an object');const result={...snapshot};for(const key of['items','projectItems','effects'])delete result[key];return result;}
export async function projectIds(store:AppStore):Promise<string[]>{const db=await store.connection();try{return(await db.raw.all('select project_id from project_items where item_id=?1 order by project_id',[fixture.MAIN])).map(row=>row.project_id);}finally{await db.close();}}
