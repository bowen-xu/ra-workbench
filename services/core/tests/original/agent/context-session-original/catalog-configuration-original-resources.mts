/** Exact original context-session catalog/configuration/group/workspace SQL. */
export const SQL = {
  "configuration_tests.rs": [
    "insert into agent_conversations(id,title,archived) values(?1,'Migrated',?2)",
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values(?1,'document',?1,'now','now')",
    "delete from agent_conversations where id=?1",
    "select count(*) from agent_context_configurations"
  ],
  "recommendation_tests.rs": [
    "create table bibliographic_items(id text primary key,title text,trashed_at text);\n      create table attachments(id text primary key,item_id text,display_name text,attachment_kind text,created_at text);\n      create table manuscripts(id text primary key,title text,status text);\n      create table manuscript_files(manuscript_id text,relative_path text,file_kind text);",
    "insert into manuscripts values(?1,'Same title','active')",
    "insert into manuscript_files values(?1,'main.tex','tex')",
    "insert into bibliographic_items values(?1,'Same title',null)",
    "insert into attachments values(?1,?1,'Same PDF','pdf','now')",
    "update manuscripts set status='archived' where id=?1",
    "create table manuscripts(id text primary key,title text,status text);\n        insert into manuscripts values('project','Project title','active');",
    "update manuscripts set status='archived'",
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('paper','document','Synthetic','now','now')",
    "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,'synthetic.pdf','application/pdf',0,'now')",
    "insert into attachments(id,item_id,display_name,content_sha256,created_at) values('pdf','paper','PDF',?1,'now')"
  ],
  "catalog_tests.rs": [
    "create table note_pages(id text primary key,title text,status text);\n        create table reading_note_sources(page_id text);",
    "insert into note_pages values(?1,'Current title','active')",
    "insert into reading_note_sources values(?1)",
    "delete from reading_note_sources",
    "update note_pages set status='trashed'",
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values ('paper','document','Synthetic','now','now')",
    "drop table identifiers",
    "update bibliographic_items set title='Uncommitted Ω',archived_at='now' where id='paper'",
    "drop table identifiers"
  ],
  "group_scope/tests.rs": [
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values ('paper','document','Fixture','now','now'),('other','document','Other','now','now')",
    "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values (?1,'fixture.pdf','application/pdf',1,'now')",
    "insert into attachments(id,item_id,content_sha256,display_name,created_at) values (?1,?2,?3,?1,'now')",
    "delete from attachments where id='excluded'",
    "update attachments set item_id='other' where id='excluded'",
    "insert into research_projects(id,title,summary,created_at) values ('project','Fixture','','now')",
    "insert into manuscripts(id,project_id,title,root_path,created_at,updated_at) values (?1,'project','Fixture','main.tex','now','now')",
    "insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values (?1,?2,'tex',1,?3,'now')"
  ],
  "workspace.rs": [
    "select m.id,m.title from agent_conversation_bindings b join manuscripts m on m.id=b.resource_id\n         where b.conversation_id=?1 and b.resource_kind='manuscript' order by b.resource_id limit 1",
    "select id,title from manuscripts where status='active' order by title,id",
    "select exists(select 1 from agent_conversations where id=?1 and archived=0 and durable_count=?2)",
    "select exists(select 1 from manuscripts where id=?1 and status='active')",
    "delete from agent_conversation_bindings where conversation_id=?1 and resource_kind='manuscript'",
    "insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values (?1,'manuscript',?2)",
    "insert into research_projects(id,title,summary,created_at) values ('p','p','','now')",
    "insert into manuscripts(id,project_id,title,created_at,updated_at) values (?1,'p','Folder','now','now')",
    "insert into agent_conversations(id,title,durable_count) values (?1,'Preserved',3)",
    "select title,durable_count from agent_conversations where id=?1",
    "update agent_conversations set archived=1"
  ]
} as const;
