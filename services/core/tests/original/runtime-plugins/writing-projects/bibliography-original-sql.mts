/** Original bibliography test SQL normal/raw literal bytes. */
const resources = {
  "adoption": [
    "select count(*) from {table} where manuscript_id=?1",
    "select citation_key from manuscript_bibliography_entries order by citation_key",
    "select count(*) from manuscript_bibliography_members m left join manuscript_bibliography_entries e on e.id=m.entry_id where e.id is null",
    "create trigger fail_adoption before insert on manuscript_bibliography_files begin select raise(abort,'original-file-write'); end;",
    "drop trigger fail_adoption"
  ],
  "entries": [
    "insert into manuscript_bibliography_entries(id,manuscript_id,citation_key,original_key,original_bibtex,imported_draft_json,bibtex_entry) values('entry',?1,'StoredKey','OriginalKey','original',?2,?3)",
    "update manuscript_bibliography_entries set imported_draft_json='{\"revision\":2}' where id='entry'",
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values(?1,'journalArticle',?1,'now','now')",
    "insert into citation_bindings(manuscript_id,source_item_id,citation_key,bibtex_entry,state,pinned_at,updated_at) values(?1,?2,?3,?4,'missing_source','pinned','updated')",
    "insert into manuscript_citation_key_bases(manuscript_id,reference_id,base_key) values(?1,'entry','OriginalBase')",
    "drop table manuscript_bibliography_members",
    "select imported_draft_json from manuscript_bibliography_entries where id='entry'"
  ],
  "host_failure": [
    "update manuscript_files set file_kind='bib' where manuscript_id=?1 and relative_path='refs.bib'",
    "select bibtex_entry from manuscript_bibliography_entries where manuscript_id=?1 and id=?2",
    "update manuscript_files set file_kind='bib' where manuscript_id=?1 and relative_path='refs.bib'",
    "create temp trigger test_bibliography_write_pause after update of bibtex_entry\n             on manuscript_bibliography_entries begin select test_bibliography_write_pause(); end;",
    "select bibtex_entry from manuscript_bibliography_entries where manuscript_id=?1 and id=?2"
  ],
  "library": [
    "insert into creators(id,family_name,given_name,literal_name) values('author','Example','A','')",
    "insert into bibliographic_items(id,item_type,title,issued_year,created_at,updated_at) values(?1,'journalArticle',?2,?3,'now','now')",
    "insert into item_creators(item_id,creator_id,role,position) values(?1,'author','author',0)",
    "insert into identifiers(id,item_id,kind,normalized_value,display_value) values('doi','doi-item','doi','10.1234/exact','10.1234/exact')",
    "update manuscript_files set file_kind='bib' where manuscript_id=?1 and relative_path='refs.bib'",
    "update bibliographic_items set title='Updated live title' where id='doi-item'",
    "select original_content from manuscript_bibliography_files where manuscript_id=?1 and relative_path='refs.bib'",
    "update bibliographic_items set archived_at='now' where id='doi-item'",
    "update bibliographic_items set archived_at=null where id='doi-item'",
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values(?1,'journalArticle',?2,'now','now')",
    "insert into citation_bindings(manuscript_id,literature_item_id,source_item_id,citation_key,bibtex_entry,state,pinned_at,updated_at) values(?1,?2,?2,?3,?4,'active','now','now')",
    "select bibtex_entry from citation_bindings where manuscript_id=?1 and source_item_id=?2"
  ],
  "mutations": [
    "update manuscript_files set file_kind='bib' where manuscript_id=?1 and relative_path='refs.bib'",
    "select original_content from manuscript_bibliography_files where manuscript_id=?1 and relative_path='refs.bib'",
    "insert into bibliographic_items(id,item_type,title,issued_year,bibtex_key,created_at,updated_at) values(?1,'journalArticle',?2,2024,'ImportedKey','original',?3)",
    "insert into project_items(project_id,item_id,added_at) values('synthetic','b','original')",
    "update manuscript_files set file_kind='bib' where manuscript_id=?1 and relative_path='refs.bib'",
    "insert into manuscript_citation_key_writes(manuscript_id,payload_json) values(?1,'invalid pending payload')",
    "select payload_json from manuscript_citation_key_writes where manuscript_id=?1"
  ],
  "rekey": [
    "update manuscript_files set file_kind='bib' where manuscript_id=?1 and relative_path='refs.bib'",
    "insert into writing_document_checkpoints(manuscript_id,relative_path,revision,checkpoint_json,updated_at) values(?1,'main.tex',1,?2,'original')",
    "select count(*) from manuscript_citation_key_writes where manuscript_id=?1",
    "create trigger reject_rekey before insert on manuscript_citation_key_bases begin select raise(abort,'synthetic rekey base failure'); end;",
    "select revision from writing_document_checkpoints where manuscript_id=?1",
    "select citation_key from manuscript_bibliography_entries where manuscript_id=?1 order by citation_key",
    "select count(*) from manuscript_citation_key_writes where manuscript_id=?1",
    "drop trigger reject_rekey",
    "select checkpoint_json from writing_document_checkpoints where manuscript_id=?1 and relative_path='main.tex'",
    "update writing_document_checkpoints set checkpoint_json='[]' where manuscript_id=?1",
    "update writing_document_checkpoints set checkpoint_json=?2 where manuscript_id=?1",
    "select revision from writing_document_checkpoints where manuscript_id=?1",
    "select citation_key from manuscript_bibliography_entries where manuscript_id=?1 order by citation_key"
  ],
  "runtime": [
    "update manuscript_files set file_kind='bib' where manuscript_id=?1 and relative_path='refs.bib'",
    "select original_content from manuscript_bibliography_files where manuscript_id=?1 and relative_path='refs.bib'",
    "select relative_path from manuscript_files where manuscript_id=?1 and file_kind='other' and relative_path like 'refs.bib.backup-%'",
    "update manuscript_files set file_kind='bib' where manuscript_id=?1 and relative_path='references.bib'",
    "select original_content from manuscript_bibliography_files where manuscript_id=?1 and relative_path='local.bib'"
  ]
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value: string | undefined = resources[source][index]; if (value === undefined) throw new Error('original SQL identity missing'); return value;}
