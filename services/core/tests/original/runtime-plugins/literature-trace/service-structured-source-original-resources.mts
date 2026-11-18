/** Exact original structured-source finite HOST and SQL; source only. */
export const HOST = "#!/bin/sh\nIFS= read -r line\nprintf 'initialize\\n' >> '__LOG__'\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"initialized\",\"capability\":\"literature.note-trace-decision\",\"version\":1}}\\n' \"$identity\"\nnumber=0\nwhile IFS= read -r line; do\n identity=${line%\\\"body\\\":*}\n case \"$line\" in\n  *'\"kind\":\"shutdown\"'*) printf 'shutdown\\n' >> '__LOG__'; printf '%s\"body\":{\"kind\":\"shutdownComplete\"}}\\n' \"$identity\"; exit 0;;\n  *'\"operation\":\"preparePaperContext\"'*|*'\"operation\":\"decidePaperRetrievalTrace\"'*) ;;\n  *) exit 43;;\n esac\n request=${line#*\\\"requestId\\\":\\\"}; request=${request%%\\\"*}\n printf 'request %s\\n' \"$request\" >> '__LOG__'\n printf 'call %s\\n' \"$number\" >> '__LOG__'\n __GATE__\n __TRANSPORT__\n package=${line#*\\\"packageKey\\\":\\\"}; package=${package%%\\\"*}\n instance=${line#*\\\"instanceId\\\":\\\"}; instance=${instance%%\\\"*}\n result=catalog-result-${request}.json\n case \"$number\" in\n __OUTPUTS__\n *) exit 44;;\n esac\n number=$((number+1))\n bytes=$(/usr/bin/wc -c < \"$result\")\n digest=$(/usr/bin/shasum -a 256 \"$result\"); digest=${digest%% *}\n printf '%s\"body\":{\"kind\":\"catalogResult\",\"payload\":{\"relativeHandle\":\"%s\",\"byteSize\":%s,\"sha256\":\"%s\",\"packageKey\":\"%s\",\"instanceId\":\"%s\",\"requestId\":\"%s\"}}}\\n' \"$identity\" \"$result\" \"$bytes\" \"$digest\" \"$package\" \"$instance\" \"$request\"\ndone\n";
export const SQL = {
  "tests.rs": [
    "select id from paper_context_snapshots",
    "select count(*) from paper_context_items where attachment_id<>'selected' or page_index<>0 or page_index is null",
    "create trigger reject_read_proof before insert on agent_text_read_scopes begin select raise(abort,'PRIVATE_READ_PROOF_DRIVER');end;",
    "select id from paper_context_snapshots"
  ],
  "tests/fixture.rs": [
    "select snapshot_json from agent_text_read_scopes where conversation_id=?1 and scope_request_id=?2",
    "update docling_parse_runs set json_content=?1 where id='parse-selected'",
    "select count(*) from paper_context_snapshots",
    "select count(*) from agent_text_read_scopes",
    "insert into agent_conversations(id,title)values(?1,'Finite native reading')",
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at)values('paper','journalArticle','Core-only reading','now','now')",
    "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at)values(?1,?2,'application/pdf',1,'now')",
    "insert into attachments(id,item_id,content_sha256,display_name,created_at)values(?1,'paper',?2,?3,'now')",
    "insert into docling_parse_runs(id,item_id,attachment_id,content_sha256,service_base_url,docling_status,parse_status,json_content,raw_response,created_at,finished_at)values(?1,'paper',?2,?3,'fixture','success','success',?4,'{}','now','now')"
  ],
  "tests/compatibility.rs": [
    "select id,context_hash from paper_context_snapshots"
  ],
  "tests/revalidation.rs": [
    "select json_content from docling_parse_runs where id='parse-selected'",
    "select json_content from docling_parse_runs where id='parse-selected'",
    "update agent_conversations set archived=1 where id=?1",
    "select json_content from docling_parse_runs where id='parse-selected'",
    "update attachments set content_sha256=?1 where id='selected'",
    "update attachments set content_sha256=?1 where id='selected'",
    "update attachments set content_sha256=?1 where id='selected'"
  ],
  "tests/lifecycle.rs": [
    "select title from note_pages where id=?1"
  ],
  "tests/paper_preparation.rs": [
    "update bibliographic_items set title='Core remains available' where id='paper'",
    "select id from paper_context_snapshots",
    "update docling_parse_runs set json_content=json_content || ' ' where attachment_id='selected'",
    "delete from llm_model_routes"
  ],
  "tests/paper_preview.rs": [
    "update paper_context_snapshots set context_schema_version=2",
    "update bibliographic_items set title='Core remains available' where id='paper'"
  ],
  "tests/paper_retrieval.rs": [
    "insert into concept_retrieval_traces(id,paper_id,query_sha256,status,config_json,context_text,context_sha256,seed_count,edge_count,source_count,external_paper_count,created_at,expires_at) values('paper-trace','paper',?1,'previewed','{}',?2,?3,0,0,0,0,'now',?4)",
    "select status from concept_retrieval_traces where id='paper-trace'",
    "update concept_retrieval_traces set context_text='changed while waiting' where id='paper-trace'",
    "delete from agent_conversation_bindings where conversation_id=?1",
    "create trigger deny_expiry before update of status on concept_retrieval_traces when new.status='expired' begin select raise(abort,'PRIVATE_TRACE_EXPIRY'); end;",
    "create trigger ignore_mark before update of status on concept_retrieval_traces when new.status='sent' begin select raise(ignore); end;"
  ],
  "tests/paper_submission.rs": [
    "insert into agent_conversations(id,title) values(?1,'Paper proof')",
    "insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'paper','paper')",
    "select (select count(*) from agent_submissions where conversation_id in (select conversation_id from agent_conversation_bindings where resource_kind='paper')),(select count(*) from agent_paper_submission_scopes),(select count(*) from data_sql_operation_receipts where kind='agent.paper.submission.prepare')",
    "delete from agent_conversation_bindings where conversation_id=?1",
    "update agent_submissions set input_json=input_json || ' ' where conversation_id=?1"
  ],
  "tests/paper_turn_sources.rs": [
    "insert into agent_conversations(id,title) values(?1,'Paper source restoration')",
    "insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'paper','paper')",
    "insert into agent_paper_submission_scopes(conversation_id,request_id,turn_id,paper_id,paper_context_snapshot_id,context_hash) values(?1,?2,?3,'paper',?4,?5)",
    "update agent_submissions set input_json=input_json || ' ' where conversation_id=?1",
    "delete from agent_conversation_bindings where conversation_id=?1"
  ]
} as const;
