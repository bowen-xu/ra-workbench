/** Exact original portrait/domain/runtime catalog SQL. */
export const SQL = {
  "portrait_context_tests.rs": [
    "create table bibliographic_items(id text,title text,item_type text,abstract_text text,issued_year integer,container_title text,volume text,issue text,pages text,url text,language text,bibtex_key text,trashed_at text,archived_at text);\n        create table creators(id text,family_name text,given_name text,literal_name text);\n        create table item_creators(item_id text,creator_id text,role text,position integer);\n        create table identifiers(id text,item_id text,kind text,display_value text);\n        create table ai_candidates(id text,candidate_kind text,current_revision integer,review_state text,evidence_bundle_id text,created_at text);\n        create table ai_candidate_revisions(candidate_id text,revision integer,payload_json);\n        create table ai_evidence_items(bundle_id text,paper_id text);\n        insert into bibliographic_items values('paper','Paper','document','',null,'','','','','','','',null,null),('empty-paper','Empty','document','',null,'','','','','','','',null,null);",
    "insert into ai_candidates values(?1,'paper_portrait_v1',1,'unreviewed',?2,?3)",
    "insert into ai_candidate_revisions values(?1,1,?2)",
    "insert into ai_evidence_items values(?1,?2)",
    "insert into ai_candidate_revisions values('first',2,?1)",
    "update ai_candidates set current_revision=2,review_state='rejected' where id='first'",
    "update ai_candidates set review_state='accepted_after_edit' where id='second'",
    "update ai_candidates set candidate_kind='paper_overview_unit_v1' where id='other-kind'",
    "insert into ai_candidate_revisions values('first',3,?1)",
    "update ai_candidates set current_revision=3,review_state='edited' where id='first'",
    "update bibliographic_items set archived_at='now' where id='paper'",
    "update ai_candidate_revisions set payload_json=?1 where candidate_id='bad-row'"
  ],
  "catalog_domain_tests.rs": [
    "insert into research_projects(id,title,summary,created_at) values('catalog-project','Catalog fixture','','now')",
    "insert into manuscripts(id,project_id,title,status,created_at,updated_at) values(?1,'catalog-project',?2,?3,'now',?4)",
    "insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,?2,?3,0,?4,'now')",
    "insert into bibliographic_items(id,item_type,title,abstract_text,archived_at,created_at,updated_at) values(?1,'document',?2,'',?3,'now',?4)",
    "insert into note_pages(id,title,created_at,updated_at) values(?1,?2,'now',?3)",
    "insert into bibliographic_items(id,item_type,title,abstract_text,created_at,updated_at) values('abstract-only','document','Background','Needle','now','102'),('attachment-only','document','Background attachment','','now','101')",
    "insert into bibliographic_items(id,item_type,title,abstract_text,trashed_at,created_at,updated_at) values('trashed','document','Needle trashed','','trashed','now','zzz')",
    "insert into note_pages(id,title,status,created_at,updated_at) values(?1,'Needle archived','archived','now','zzz')",
    "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,'object','application/pdf',0,'now')",
    "insert into attachments(id,item_id,display_name,attachment_kind,content_sha256,created_at) values(?1,?2,?3,?4,?5,?6)"
  ],
  "catalog_runtime_tests.rs": [
    "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,'fixture.pdf','application/pdf',1,'now')",
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values(?1,'document',?2,'now',?3)",
    "update bibliographic_items set trashed_at='now' where id='paper-64'",
    "update bibliographic_items set archived_at='now' where id='paper-63'",
    "insert into attachments(id,item_id,content_sha256,display_name,attachment_kind,created_at) values(?1,'paper-63',?2,?3,?4,?5)",
    "insert into agent_conversations(id,title) values(?1,'Context catalog fixture')",
    "select 'PRIVATE_SQL','unsafe'",
    "create table bibliographic_items(id,title,abstract_text,trashed_at,updated_at);\n        create table attachments(id,item_id,display_name,attachment_kind,created_at);\n        insert into bibliographic_items values('paper','Needle','','now','now');\n        insert into attachments values('pdf','paper','Synthetic.pdf','pdf','now');",
    "update bibliographic_items set trashed_at=null",
    "update attachments set display_name=x'50524956415445'",
    "drop table bibliographic_items",
    "select id,title"
  ],
  "catalog_writing_runtime_tests.rs": [
    "insert into research_projects(id,title,summary,created_at) values('p','Synthetic','','now')",
    "insert into manuscripts(id,project_id,title,created_at,updated_at) values(?1,'p',?2,'now',?3)",
    "insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,?2,?3,0,?4,'now')",
    "update manuscripts set status='archived' where id=?1",
    "update manuscripts set status='archived' where id=?1",
    "insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,'sections/intro.tex','tex',0,?2,'now')",
    "update manuscripts set title=x'50524956415445' where id=?1"
  ]
} as const;
