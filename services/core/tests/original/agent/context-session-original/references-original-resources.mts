/** Exact original references and qualification SQL. */
export const SQL = {
  "references/tests.rs": [
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values ('paper','document','Fixture','now','now'),('other','document','Other','now','now')"
  ],
  "references/tests/qualification_fixture.rs": [
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('paper','document','Selected synthetic paper','now','now'),('other','document','Other synthetic paper','now','now')",
    "insert into agent_conversations(id,title) values(?1,'Context qualification')",
    "update structured_resources set content_json=?1,baseline_json=?1 where id=?2"
  ],
  "references/tests/qualification_restore.rs": [
    "select count(*) from agent_submissions"
  ]
} as const;
