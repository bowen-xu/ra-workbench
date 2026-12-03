/** Original compile/catalog/assets/transfer/ordinary context/shared writing fixture SQL literal bytes. */
const resources = {
  "compile": [
    "select status from manuscript_compile_runs where id=?1",
    "select count(*) from manuscript_compile_runs",
    "select status from manuscript_compile_runs where id=?1"
  ],
  "catalog": [
    "select count(*) from writing_note_catalog where manuscript_id=?1 and state='pending'",
    "select search_text,folded_text from writing_note_catalog_body where manuscript_id=?1 and relative_path='notes/00.ranote'",
    "select error_cause from writing_note_catalog where manuscript_id=?1 and relative_path=?2",
    "update writing_note_catalog set state='error',error_cause='fixture' where manuscript_id=?1 and relative_path='a.ranote'",
    "select error_cause from writing_note_catalog where manuscript_id=?1 and relative_path='a.ranote'",
    "select search_text from writing_note_catalog_body where manuscript_id=?1 and relative_path='a.ranote'",
    "create table synthetic_catalog_prefix(value text);create temp trigger test_catalog_fail before update on writing_note_catalog when new.relative_path='b.ranote' and new.state='ready' begin insert into synthetic_catalog_prefix values('prefix');select raise(fail,'PRIVATE_CATALOG_FAILURE');end;",
    "select relative_path,state from writing_note_catalog order by relative_path",
    "select count(*) from synthetic_catalog_prefix",
    "drop trigger test_catalog_fail",
    "delete from manuscript_files where manuscript_id=?1 and relative_path='note.ranote'",
    "select count(*) from writing_note_catalog",
    "create temp trigger test_catalog_rollback before update on writing_note_catalog when new.state='ready' begin select raise(rollback,'PRIVATE_CATALOG_ROLLBACK');end;",
    "select state from writing_note_catalog",
    "select count(*) from writing_note_catalog_body",
    "update writing_note_catalog set state='error',error_cause='fixture';create table synthetic_retry_prefix(value text);create temp trigger test_catalog_retry_fail before update on writing_note_catalog when old.state='error' and new.state='pending' begin insert into synthetic_retry_prefix values('prefix');select raise(fail,'PRIVATE_RETRY_FAILURE');end;",
    "select count(*) from synthetic_retry_prefix",
    "select state from writing_note_catalog",
    "drop trigger test_catalog_retry_fail"
  ],
  "assets": [
    "select file_kind,byte_size,sha256 from manuscript_files\n                 where manuscript_id=?1 and relative_path=?2",
    "create trigger reject_asset after insert on manuscript_files when new.file_kind='other' begin select raise(fail,'synthetic asset failure'); end;",
    "select count(*) from manuscript_files where file_kind='other'",
    "drop trigger reject_asset",
    "create trigger pause_asset after insert on manuscript_files when new.file_kind='other' begin select asset_index_pause(); end;",
    "select count(*) from manuscript_files where file_kind='other'"
  ],
  "transfer": [
    "select original_content from manuscript_bibliography_files where manuscript_id=?1 and relative_path='references.bib'",
    "select count(*) from manuscripts",
    "create trigger fail_transfer_file before insert on manuscript_files begin select raise(abort,'synthetic import fault'); end;",
    "select count(*) from manuscripts",
    "select count(*) from manuscript_files",
    "drop trigger fail_transfer_file;",
    "create trigger pause_transfer_index after insert on manuscript_files begin select transfer_index_pause(new.manuscript_id); end;",
    "select count(*) from manuscripts where title='Retained import'",
    "select count(*) from manuscript_files where manuscript_id=?1",
    "select count(*) from manuscript_bibliography_entries where manuscript_id=?1"
  ],
  "independent": [
    "select count(*) from agent_submissions",
    "update manuscripts set status='archived' where id=?1"
  ],
  "writing_fixture": [
    "insert into research_projects(id,title,summary,created_at) values ('project','fixture','','now')",
    "insert into manuscripts(id,project_id,title,root_path,created_at,updated_at) values (?1,'project','fixture','main.tex','now','now')",
    "insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values (?1,'manuscript',?2)",
    "insert into llm_provider_configs(provider_id,enabled,base_url,timeout_ms,updated_at) values ('deepseek',1,'',60000,'now') on conflict(provider_id) do update set enabled=1,base_url=''",
    "insert into llm_model_routes(route_kind,route_id,model_kind,provider_id,model_id,updated_at) values ('default','text','text','deepseek','fixture-model','now') on conflict(route_kind,route_id) do update set provider_id='deepseek',model_id='fixture-model'",
    "insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values (?1,'main.tex','tex',17,?2,'now')"
  ]
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value: string | undefined = resources[source][index]; if (value === undefined) throw new Error('original SQL identity missing'); return value;}
