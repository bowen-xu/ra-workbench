// Original reference_records_check/readback.rs: nine strict ValueRef projections and immutable history.
import type{AppStore}from'../../../storage/index.mts';import type{Connection}from'../../../sqlite.mts';
import{ReferenceRecordDraftSerde,type ReferenceRecordDraft}from'@research-assistant/workbench-backend-sdk/reference-records';import{type JsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';import{rustEqual}from'@research-assistant/workbench-backend-sdk/rust-values';import{normalizeUuid}from'@research-assistant/workbench-backend-sdk/serde';
const PROJECTIONS:readonly(readonly[string,string])[]=[
  [
    "records",
    "select id,citing_paper_id,source_anchor_id,raw_text,fields_json,parse_state,identity_state,matched_item_id,semantic_state,usage_kind,usage_summary,usage_anchor_id,provenance_kind,current_revision,created_at,updated_at from reference_records order by updated_at desc,id"
  ],
  [
    "revisions",
    "select id,reference_record_id,revision,snapshot_json,editor_kind,change_reason,created_at from reference_record_revisions order by reference_record_id,revision"
  ],
  [
    "items",
    "select id,item_type,title,archived_at,trashed_at,created_at,updated_at from bibliographic_items order by id"
  ],
  [
    "content",
    "select sha256,relative_path,mime_type,byte_size,created_at from content_objects order by sha256"
  ],
  [
    "attachments",
    "select id,item_id,content_sha256,display_name,created_at from attachments order by id"
  ],
  [
    "anchors",
    "select id,item_id,attachment_id,content_sha256,selector_version,page_index,page_label,rects_json,quote_exact,quote_prefix,quote_suffix,selector_json,created_at from source_anchors order by id"
  ],
  [
    "notePages",
    "select id,title,parent_page_id,revision,created_at,updated_at from note_pages where id='reference-cli-core-note'"
  ],
  [
    "noteRevisions",
    "select id,page_id,page_revision,schema_version,document_json,reason,created_at from note_revisions where page_id='reference-cli-core-note' order by page_revision"
  ],
  [
    "noteLinks",
    "select id,source_page_id,target_kind,target_id,relation_type,target_snapshot_json,created_at from note_links where source_page_id='reference-cli-core-note' order by id"
  ]
];
async function rows(db:Connection,sql:string):Promise<JsonValue>{const statement=await db.prepare(sql),names=statement.columnNames(),cursor=await statement.query([]),values:JsonValue[]=[];try{for(let row=await cursor.next();row!==null;row=await cursor.next()){const fields:Record<string,JsonValue>={};for(let index=0;index<names.length;index++){const value=row.getRef(index);switch(value.kind){case'Null':fields[names[index]!]=null;break;case'Integer':fields[names[index]!]=value.value;break;case'Text':fields[names[index]!]=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(value.value);break;case'Real':case'Blob':throw new Error('unexpected synthetic reference primitive');}}values.push(fields);}return values;}finally{await cursor.close();await statement.finalize();}}
export async function snapshot(store:AppStore):Promise<Record<string,JsonValue>>{const db=await store.connection();try{const result:Record<string,JsonValue>={};for(const[name,sql]of PROJECTIONS)result[name]=await rows(db.raw,sql);return result;}finally{await db.close();}}
export function protectedRows(snapshot:Record<string,JsonValue>):JsonValue{const fields:Record<string,JsonValue>={};for(const name of['items','content','attachments','anchors','notePages','noteRevisions','noteLinks']){if(!(name in snapshot))throw new Error('missing protected reference projection');fields[name]=structuredClone(snapshot[name]!);}return fields;}
export function history(snapshot:Record<string,JsonValue>,id:string,drafts:readonly ReferenceRecordDraft[]):void{const rows=snapshot.revisions;if(!Array.isArray(rows))throw new Error('missing reference history rows');if(rows.length!==drafts.length)throw new Error('reference immutable history row count changed');for(let index=0;index<rows.length;index++){const row=rows[index]as Record<string,JsonValue>,draft=drafts[index]!;if(typeof row.id!=='string')throw new Error('reference history lost actual UUID');normalizeUuid(row.id);if(typeof row.snapshot_json!=='string')throw new Error('missing original draft snapshot');const stored=ReferenceRecordDraftSerde.decode(Buffer.from(row.snapshot_json,'utf8'));if(!rustEqual(stored,draft)||row.reference_record_id!==id||row.revision!==BigInt(index+1)||row.editor_kind!=='human'||row.change_reason!==draft.changeReason.trim())throw new Error('reference immutable history lost original draft, order, identity or reason');}}
