/** Exact original context_session/tests.rs SQL in source order. */
export const SQL = [
  "insert into agent_conversations(id,title) values (?1,'Independent')",
  "select count(*) from agent_submissions",
  "insert into agent_conversations(id,title) values (?1,'Independent')",
  "insert into agent_conversations(id,title,archived,durable_count,created_at,updated_at) values (?1,'Independent',0,0,'2026-10-10','2026-10-10')",
  "insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values (?1,'paper','other-paper')",
  "insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values (?1,'manuscript','editable-directory')",
  "delete from agent_conversation_bindings",
  "update agent_conversations set archived=1",
  "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values ('paper','document','Synthetic','now','now')",
  "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values (?1,'synthetic.pdf','application/pdf',100,'now')",
  "insert into attachments(id,item_id,content_sha256,display_name,created_at) values ('attachment','paper',?1,'Synthetic.pdf','now')",
  "insert into attachment_page_texts values ('attachment',0,'Do not use indexed text','now')",
  "insert into docling_parse_runs(id,item_id,attachment_id,content_sha256,service_base_url,docling_status,parse_status,json_content,raw_response,created_at,finished_at) values ('parse','paper','attachment',?1,'fixture','success','success',?2,'{}','now','now')",
  "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values (?1,'changed.pdf','application/pdf',100,'now')",
  "update attachments set content_sha256=?1 where id='attachment'",
  "insert into agent_conversations(id,title) values (?1,'Independent')",
  "insert into note_pages(id,title,created_at,updated_at) values (?1,'Original saved note','now','now')",
  "update note_pages set title='New saved version',revision=revision+1 where id=?1"
] as const;
