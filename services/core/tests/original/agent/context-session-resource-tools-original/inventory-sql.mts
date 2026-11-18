// Exact original dynamic/structured synthetic SQL literal values.
export const DYNAMIC_SQL=[
  "update note_pages set status='trashed' where id=?1",
  "insert or ignore into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values (?1,'fixture.pdf','application/pdf',1,'now')",
  "insert into attachments(id,item_id,content_sha256,display_name,created_at) values (?1,'paper',?2,?1,'now')",
  "insert into docling_parse_runs(id,item_id,attachment_id,content_sha256,service_base_url,docling_status,parse_status,json_content,raw_response,created_at,finished_at) values ('parse','paper','new',?1,'fixture','success','success',?2,'{}','now','now')",
  "delete from attachments where id='new'",
  "delete from reading_note_sources where page_id=?1",
  "update note_pages set status='trashed' where id=?1"
] as const;
export const STRUCTURED_SQL=[
  "update structured_resources set reviewed_fields_json='{}' where paper_id='paper'",
  "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,?2,'application/pdf',1,'now')",
  "insert into attachments(id,item_id,content_sha256,display_name,created_at) values(?1,'paper',?2,?3,'now')",
  "insert into docling_parse_runs(id,item_id,attachment_id,content_sha256,service_base_url,docling_status,parse_status,json_content,raw_response,created_at,finished_at) values(?1,'paper',?2,?3,'fixture','success','success',?4,'{}','now','now')",
  "select snapshot_json from agent_text_read_scopes where conversation_id=?1 and scope_request_id=?2 and path='source://library/paper'",
  "select count(*) from paper_context_items where snapshot_id=?1 and attachment_id='unselected'",
  "select count(*) from paper_context_items where snapshot_id=?1 and (page_index is null or page_index!=0)"
] as const;
