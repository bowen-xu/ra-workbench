// Original trash_cleanup_check/readback.rs: all25 projections and exact11 count checks.
import type{AppStore}from'../../../storage/index.mts';import type{Connection}from'../../../sqlite.mts';import{type JsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';import{rustEqual}from'@research-assistant/workbench-backend-sdk/rust-values';import*as fixture from'./fixture.mts';
const PROJECTIONS:readonly(readonly[string,string])[]=[
  [
    "items",
    "select id,item_type,title,abstract_text,issued_year,archived_at,trashed_at,created_at,updated_at from bibliographic_items where id like 'cleanup-%' order by id"
  ],
  [
    "attachments",
    "select id,item_id,content_sha256,display_name,attachment_kind,source_path,created_at from attachments where id like 'cleanup-%' order by id"
  ],
  [
    "anchors",
    "select id,item_id,attachment_id,content_sha256,selector_version,page_index,page_label,rects_json,quote_exact,quote_prefix,quote_suffix,selector_json,created_at from source_anchors where id='cleanup-anchor'"
  ],
  [
    "readingStates",
    "select attachment_id,item_id,page_index,zoom,updated_at,view_state_json from reading_states where item_id like 'cleanup-%' order by item_id"
  ],
  [
    "contexts",
    "select id,paper_id,context_hash,context_schema_version,created_at from paper_context_snapshots where id like 'cleanup-%' order by id"
  ],
  [
    "history",
    "select id,paper_id,revision,profile_refs_json,created_at from paper_reading_profile_selection_revisions where id like 'cleanup-%' order by id"
  ],
  [
    "content",
    "select sha256,relative_path,mime_type,byte_size,created_at from content_objects where sha256='eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'"
  ],
  [
    "gc",
    "select content_sha256,unreferenced_since,not_before,reason,attempt_count,last_attempt_at,last_error_code from content_object_gc_candidates where content_sha256='eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'"
  ],
  [
    "scope",
    "select item_id,table_name,row_key from literature_cleanup_rows where item_id like 'cleanup-%' order by item_id,table_name,row_key"
  ],
  [
    "readingSources",
    "select block_id,page_id,note_type,color,current_anchor_id,paper_id_snapshot,paper_title_snapshot,attachment_id_snapshot,attachment_name_snapshot,content_sha256,page_index,page_label,rects_json,quote_exact,quote_prefix,quote_suffix,locator_version,created_at,updated_at,selector_json from reading_note_sources where page_id='cleanup-reading-note'"
  ],
  [
    "notePages",
    "select id,title,parent_page_id,position,status,is_favorite,revision,schema_version,created_at,updated_at,trashed_at,document_title from note_pages where id in('cleanup-independent-note','cleanup-reading-note') order by id"
  ],
  [
    "noteBlocks",
    "select id,scope_kind,page_id,parent_block_id,position,block_type,props_json,content_json,plain_text,schema_version,revision,status,is_favorite,created_at,updated_at,trashed_at from note_blocks where page_id in('cleanup-independent-note','cleanup-reading-note') order by id"
  ],
  [
    "noteRevisions",
    "select id,page_id,page_revision,schema_version,document_json,reason,created_at,is_pinned from note_revisions where page_id in('cleanup-independent-note','cleanup-reading-note') order by page_id,page_revision"
  ],
  [
    "noteLinks",
    "select id,source_page_id,target_kind,target_id,relation_type,target_snapshot_json,created_at from note_links where source_page_id in('cleanup-independent-note','cleanup-reading-note') order by id"
  ],
  [
    "readingMap",
    "select legacy_id,page_id from reading_note_page_map where page_id='cleanup-reading-note'"
  ],
  [
    "search",
    "select item_id,title,creators,identifiers,tags,full_text from literature_search where item_id like 'cleanup-%' order by item_id,rowid"
  ],
  [
    "noteRevisionAssets",
    "select revision_id,content_sha256 from note_revision_assets where revision_id in(select id from note_revisions where page_id in('cleanup-independent-note','cleanup-reading-note')) order by revision_id,content_sha256"
  ],
  [
    "noteIndex",
    "select id,schema_version,state,last_rebuilt_at,last_error_code from note_index_state where id=1"
  ],
  [
    "noteFts",
    "select object_id,object_kind,title,body,citation_text,paper_title,creators,tags,project_titles,source_state,updated_at from note_search where object_id in('cleanup-independent-note','cleanup-reading-note','cleanup-reading-alias') order by object_kind,object_id,rowid"
  ],
  [
    "noteCatalog",
    "select id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,revision,catalog_title_key,catalog_title_down,catalog_category_key,catalog_category_down,catalog_source_key,catalog_source_down,catalog_updated_ms from note_page_catalog where id in('cleanup-independent-note','cleanup-reading-note') order by id"
  ],
  [
    "noteTitleCache",
    "select page_id,body_title from note_catalog_title_cache where page_id in('cleanup-independent-note','cleanup-reading-note') order by page_id"
  ],
  [
    "noteMetadata",
    "select page_id,search_text,folded_text from note_catalog_metadata_text where page_id in('cleanup-independent-note','cleanup-reading-note') order by page_id"
  ],
  [
    "noteMetadataSearch",
    "select rowid,folded_text from note_catalog_metadata_search where rowid in(select rowid from note_catalog_metadata_text where page_id in('cleanup-independent-note','cleanup-reading-note')) order by rowid"
  ],
  [
    "noteCatalogState",
    "select generation from note_page_catalog_state where id=1"
  ],
  [
    "noteSearchState",
    "select generation from note_catalog_search_state where id=1"
  ]
];
const COUNT_CHECKS:readonly(readonly[string,number])[]=[
  [
    "select count(*) from attachments where id='cleanup-first-pdf'",
    0
  ],
  [
    "select count(*) from attachments where id='cleanup-independent-pdf'",
    1
  ],
  [
    "select count(*) from source_anchors where id='cleanup-anchor'",
    0
  ],
  [
    "select count(*) from reading_states where item_id='cleanup-first'",
    0
  ],
  [
    "select count(*) from content_objects where sha256='eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'",
    1
  ],
  [
    "select count(*) from content_object_gc_candidates where content_sha256='eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'",
    0
  ],
  [
    "select count(*) from literature_cleanup_rows where item_id like 'cleanup-%'",
    0
  ],
  [
    "select count(*) from paper_context_snapshots where id='cleanup-first-context'",
    0
  ],
  [
    "select count(*) from paper_reading_profile_selection_revisions where id='cleanup-first-revision'",
    0
  ],
  [
    "select count(*) from paper_context_snapshots where id in('cleanup-second-context','cleanup-third-context','cleanup-independent-paper-context')",
    3
  ],
  [
    "select count(*) from paper_reading_profile_selection_revisions where id in('cleanup-second-revision','cleanup-third-revision','cleanup-independent-paper-revision')",
    3
  ]
];
async function rows(db:Connection,sql:string):Promise<JsonValue>{const statement=await db.prepare(sql),names=statement.columnNames(),cursor=await statement.query([]),values:JsonValue[]=[];try{for(let row=await cursor.next();row!==null;row=await cursor.next()){const fields:Record<string,JsonValue>={};for(let index=0;index<names.length;index++){const value=row.getRef(index);switch(value.kind){case'Null':fields[names[index]!]=null;break;case'Integer':fields[names[index]!]=value.value;break;case'Real':{const bits=new DataView(new ArrayBuffer(8));bits.setFloat64(0,value.value,true);fields[names[index]!]={f64Bits:bits.getBigUint64(0,true).toString(16).padStart(16,'0')};break;}case'Text':fields[names[index]!]=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(value.value);break;case'Blob':fields[names[index]!]={blobHex:Buffer.from(value.value).toString('hex')};break;}}values.push(fields);}return values;}finally{await cursor.close();await statement.finalize();}}
export async function snapshot(store:AppStore):Promise<Record<string,JsonValue>>{const db=await store.connection();try{const result:Record<string,JsonValue>={};for(const[name,sql]of PROJECTIONS)result[name]=await rows(db.raw,sql);return result;}finally{await db.close();}}

export async function assertPartial(store:AppStore,notes:JsonValue):Promise<void>{if(!rustEqual(await fixture.notes(store),notes))throw new Error('cleanup changed a retained Core Note document');const db=await store.connection();try{const remaining=(await db.raw.all("select id from bibliographic_items where id like 'cleanup-%' order by id")).map(row=>row.id);if(!rustEqual(remaining,[fixture.ACTIVE,fixture.RECENT,fixture.SECOND,fixture.THIRD]))throw new Error('cleanup did not retain exactly the failed/later/recent/independent items');const statement=await db.raw.prepare('select current_anchor_id,paper_id_snapshot,content_sha256,(select plain_text from note_blocks where page_id=?1 order by position limit 1) from reading_note_sources where page_id=?1');try{const row=await statement.queryRow([fixture.READING_NOTE]);if(!rustEqual([row.get(0),row.get(1),row.get(2),row.get(3)],[null,fixture.FIRST,fixture.CONTENT,fixture.BODY]))throw new Error('cleanup lost the retained reading body or source snapshot');}finally{await statement.finalize();}for(const[sql,expected]of COUNT_CHECKS){const stmt=await db.raw.prepare(sql);try{const row=await stmt.queryRow([]);if(row.get(0)!==BigInt(expected))throw new Error('cleanup lost scope rollback or independently retained synthetic data');}finally{await stmt.finalize();}}if(!db.raw.isAutocommit())throw new Error('cleanup left the SQL owner unsettled');}finally{await db.close();}}
export function assertSecondRollback(before:Record<string,JsonValue>,after:Record<string,JsonValue>):void{for(const key of['items','contexts','history','search']){const select=(snapshot:Record<string,JsonValue>):JsonValue[]=>{const rows=snapshot[key];if(!Array.isArray(rows))throw new Error('missing cleanup snapshot rows');return rows.filter(value=>{const row=value as Record<string,JsonValue>;return row.id===fixture.SECOND||row.paper_id===fixture.SECOND||row.item_id===fixture.SECOND;}).map(row=>structuredClone(row));};if(!rustEqual(select(before),select(after)))throw new Error('failed second item did not roll back its fixed rows');}for(const key of['notePages','noteBlocks','noteRevisions','noteLinks','readingMap','content','gc'])if(!rustEqual(before[key],after[key]))throw new Error('cleanup changed preserved Core note storage or shared content');}
