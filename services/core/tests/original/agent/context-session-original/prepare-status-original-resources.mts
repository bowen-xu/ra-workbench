/** Exact original prepare_status/runtime_tests SQL. */
export const SQL = {
  "prepare_status/runtime_tests.rs": [
    "insert into note_pages(id,title,created_at,updated_at) values(?1,'Core source note','now','now')",
    "select count(*) from data_sql_operation_receipts where operation_id=?1"
  ],
  "prepare_status/runtime_tests/mixed.rs": [
    "select count(*) from agent_text_read_scopes where conversation_id=?1 and scope_request_id=?2",
    "update note_pages set status='trashed' where id=?1"
  ],
  "prepare_status/runtime_tests/mixed/pdf.rs": [
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('mixed-paper','document','Mixed PDF source','now','now')",
    "select count(*) from agent_text_read_scopes where conversation_id=?1 and scope_request_id=?2",
    "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,?1,'application/pdf',1,'now')",
    "update attachments set content_sha256=?1 where id='mixed-pdf'",
    "update bibliographic_items set trashed_at='now' where id='mixed-paper'"
  ],
  "prepare_status/runtime_tests/mixed/structured.rs": [
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('structured-paper','document','Structured sources','now','now')",
    "update structured_resources set content_json=?1,baseline_json=?1 where id=?2",
    "select count(*) from agent_text_read_scopes where scope_request_id=?1",
    "select count(*) from agent_text_read_scopes where scope_request_id=?1",
    "select path,version,snapshot_json from agent_text_read_scopes where conversation_id=?1 and scope_request_id=?2 order by path",
    "update structured_resources set content_json=?1,revision=revision+1 where id=?2",
    "insert into structured_resource_drafts(id,resource_id,creator_scope,creator_conversation_id,base_revision,revision,content,content_hash) select ?1,id,?2,?2,revision,1,?3,?4 from structured_resources where id=?5",
    "select content_json from structured_resources where id=?1",
    "update bibliographic_items set trashed_at='now' where id='structured-paper'"
  ]
} as const;
