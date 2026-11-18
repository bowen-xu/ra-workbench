/** Exact original execution test/helper SQL bytes. */
const resources = {
  "execution": [
    "select json_extract(payload_json,'$.payload.error') from agent_items where conversation_id=?1 and json_extract(payload_json,'$.payload.turnId')=?2 and json_extract(payload_json,'$.payload.type')='modelRequestFailed' order by ordinal",
    "delete from agent_conversation_bindings",
    "select count(*) from agent_items",
    "create table child_unknown_parent(id integer primary key);\n      create table child_unknown_deferred(id integer references child_unknown_parent(id) deferrable initially deferred);\n      create trigger child_unknown_commit after insert on data_sql_operation_receipts when new.kind='agent.conversation.create_bound'\n      begin insert into child_unknown_deferred(id) values(9); end;",
    "update llm_provider_configs set enabled=1,base_url='' where provider_id='openai'"
  ],
  "profile": [
    "select count(*) from agent_items"
  ],
  "runtimeSources": [
    "delete from agent_conversation_bindings"
  ],
  "queued": [
    "select json_extract(payload_json,'$.payload.type'), substr(json_extract(payload_json,'$.payload.error'),1,256), json_extract(payload_json,'$.payload.category') from agent_items where conversation_id=?1 order by ordinal desc limit 12"
  ],
  "paused": [],
  "shell": [
    "insert into agent_text_tool_contracts(conversation_id,request_id,version) values(?1,?2,1)",
    "select json_extract(payload_json,'$.payload.message') from agent_items where conversation_id=?1 and json_extract(payload_json,'$.payload.type')='error' order by seq desc limit 1"
  ],
  "skills": [],
  "childCleanup": [
    "create trigger fixture_child_submission_failure before insert on agent_submissions begin select raise(abort, 'synthetic submission failure'); end;\n      create trigger fixture_child_archive_failure before update of archived on agent_conversations begin select raise(abort, 'synthetic archive failure'); end;",
    "create trigger fixture_child_submission_failure before insert on agent_submissions begin select raise(abort, 'synthetic submission failure'); end;\n      create table fixture_cleanup_parent(id integer primary key);\n      create table fixture_cleanup_deferred(id integer references fixture_cleanup_parent(id) deferrable initially deferred);\n      create trigger fixture_cleanup_commit_unknown after insert on data_sql_operation_receipts when new.kind='agent.conversation.archive' begin insert into fixture_cleanup_deferred(id) values(9); end;",
    "create trigger fixture_child_submission_failure before insert on agent_submissions begin select raise(abort, 'synthetic submission failure'); end;\n      create table fixture_prepare_parent(id integer primary key);\n      create table fixture_prepare_deferred(id integer references fixture_prepare_parent(id) deferrable initially deferred);\n      create trigger fixture_prepare_commit_unknown after insert on data_sql_operation_receipts when new.kind='agent.child.cleanup.prepare' begin insert into fixture_prepare_deferred(id) values(9); end;",
    "select (select count(*) from agent_child_cleanup_intents), (select count(*) from data_sql_operation_receipts where kind='agent.conversation.archive')",
    "select archived from agent_conversations where id=?1",
    "drop trigger fixture_prepare_commit_unknown;",
    "select child_id,request_id,archive_operation_id,expected_watermark,epoch from agent_child_cleanup_intents"
  ],
  "childWrite": [
    "create table fixture_submission_parent(id integer primary key);\n      create table fixture_submission_deferred(id integer references fixture_submission_parent(id) deferrable initially deferred);\n      create trigger fixture_submission_commit_unknown after insert on data_sql_operation_receipts when new.kind='agent.child.submission' begin insert into fixture_submission_deferred(id) values(9); end;",
    "select (select archived from agent_conversations where id=?1), (select count(*) from agent_child_cleanup_intents), (select count(*) from data_sql_operation_receipts where kind='agent.conversation.archive')"
  ],
  "hooks": [
    "select count(*) from agent_stop_hook_finishes",
    "select count(*) from agent_stop_hook_results where json_extract(outcome_json,'$.status.kind')='failed'",
    "select json_extract(outcome_json,'$.status.diagnostic') from agent_stop_hook_results where json_extract(outcome_json,'$.status.kind')='failed'",
    "delete from agent_execution_workspaces where conversation_id=?1 and request_id=?2"
  ],
  "native": [
    "insert into research_projects(id,title,summary,created_at) values(?1,'Native Agent acceptance','Synthetic only','2026-10-07T00:00:00Z')",
    "insert into manuscripts(id,project_id,title,root_path,status,created_at,updated_at) values(?1,?2,'Native Agent acceptance','main.tex','active','2026-10-07T00:00:00Z','2026-10-07T00:00:00Z')",
    "insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'manuscript',?2)",
    "insert into llm_provider_configs(provider_id,enabled,base_url,timeout_ms,updated_at) values('deepseek',1,'',60000,'2026-10-07T00:00:00Z') on conflict(provider_id) do update set enabled=1,base_url=''",
    "insert into llm_model_routes(route_kind,route_id,model_kind,provider_id,model_id,updated_at) values('default','text','text','deepseek','fixture-model','2026-10-07T00:00:00Z') on conflict(route_kind,route_id) do update set provider_id='deepseek',model_id='fixture-model'",
    "insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,?2,'tex',?3,?4,'2026-10-07T00:00:00Z')",
    "insert into agent_text_tool_contracts(conversation_id,request_id,version) values(?1,?2,1)",
    "select json_extract(payload_json,'$.payload.type'),json_extract(payload_json,'$.payload.error') from agent_items where conversation_id=?1 order by ordinal",
    "select count(*) from agent_proposal_applications",
    "select count(*) from writing_document_checkpoints"
  ],
  "nativeDeletion": [
    "select json_group_array(json_object('id',id,'change',change_set_id,'direction',direction,'status',status)) from (select * from agent_proposal_applications order by id)",
    "select json_group_array(json_object('application',application_id,'path',relative_path,'phase',phase,'session',expected_editor_session,'revision',expected_editor_revision,'result',result_editor_revision)) from (select * from agent_proposal_application_files order by application_id,relative_path)",
    "select json_group_array(json_object('change',change_set_id,'path',relative_path,'before',before_sha256,'after',after_sha256,'source',source_json)) from (select * from agent_change_set_files order by change_set_id,relative_path)",
    "select json_group_array(json_object('path',relative_path,'revision',revision,'checkpoint',checkpoint_json)) from (select * from writing_document_checkpoints order by relative_path)",
    "select (select count(*) from agent_proposal_applications where direction='apply' and status='applying'),(select count(*) from agent_proposal_application_files where phase='pending' and result_editor_revision is null),(select count(*) from agent_proposal_application_files)",
    "select relative_path,phase,result_editor_revision from agent_proposal_application_files where phase='acknowledged'"
  ],
  "nativeTransport": [
    "insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,'synthetic.bin','other',?2,?3,'2026-10-07T00:00:00Z')"
  ],
  "nativeExpectations": []
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value = resources[source][index]; if (value === undefined) throw new RangeError(`Original execution SQL ${source}:${index}`); return value;}
