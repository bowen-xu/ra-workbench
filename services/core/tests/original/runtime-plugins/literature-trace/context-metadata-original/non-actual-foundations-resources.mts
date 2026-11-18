/** Exact original non-actual flow/revalidation/lifecycle/retrieval SQL. */
export const SQL = {
  "flow.rs": [
    "update note_blocks set content_json='\"invalid-note-content\"' where page_id=?1",
    "select snapshot_json from agent_text_read_scopes where conversation_id=?1 and scope_request_id=?2 and path=?3"
  ],
  "revalidation.rs": [
    "update bibliographic_items set title=?1 where id='paper'",
    "update creators set given_name=?1 where id='creator'",
    "update identifiers set display_value=?1 where id='identifier'",
    "update agent_conversations set archived=1 where id=?1"
  ],
  "lifecycle.rs": [
    "select title from note_pages where id=?1",
    "begin deferred;",
    "begin deferred;"
  ],
  "retrieval_waits.rs": [
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('appeared','journalArticle','Appeared','now','now')"
  ]
} as const;
