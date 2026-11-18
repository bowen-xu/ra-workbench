/** Exact original finite host/failed initialize and SQL literal bytes; not executed in source transfer. */
export const HOST = "#!/bin/sh\nIFS= read -r line\nprintf 'initialize\\n' >> lifecycle.log\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"initialized\",\"capability\":\"literature.note-trace-decision\",\"version\":1}}\\n' \"$identity\"\nIFS= read -r line\ncase \"$line\" in *'\"kind\":\"shutdown\"'*) ;; *) printf 'unexpected\\n' >> lifecycle.log; exit 43 ;; esac\nprintf 'shutdown\\n' >> lifecycle.log\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"shutdownComplete\"}}\\n' \"$identity\"\n";
export const WRONG_INITIALIZE = "#!/bin/sh\nIFS= read -r line\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"initialized\",\"capability\":\"wrong-capability\",\"version\":1}}\\n' \"$identity\"\n";
export const SQL = {
  "fixture": [
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('paper','journalArticle','Synthetic paper','now','now');insert into structured_reading_units(id,paper_id,unit_kind,title,body,epistemic_role,created_at,updated_at) values('unit','paper','research_question','Question','Original manual body.','question','now','now');",
    "select count(*) from structured_resource_legacy_imports where import_key='paper:paper'",
    "select content_json from structured_resources where paper_id='paper' and kind='structuredReading'",
    "select coalesce(content_json,'') from structured_resources where paper_id='paper' and kind='structuredReading'",
    "select legacy_id,legacy_revision,resource_id,payload_json from structured_resource_legacy_versions where legacy_id like 'reading-profile:%' or legacy_id like 'template:%' order by legacy_id,legacy_revision"
  ],
  "tests": [
    "select exists(select 1 from structured_resource_legacy_versions where legacy_id='template:catalog:synthetic-catalog')"
  ],
  "sources": [
    "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,'synthetic.pdf','application/pdf',1,'now')",
    "insert into attachments(id,item_id,content_sha256,display_name,created_at) values('attachment','paper',?1,'synthetic.pdf','now')",
    "insert into docling_parse_runs(id,item_id,attachment_id,content_sha256,service_base_url,docling_status,parse_status,raw_response,created_at,finished_at) values('parse','paper','attachment',?1,'fixture','success','success','{}','now','now')",
    "insert into paper_context_snapshots(id,paper_id,context_hash,context_schema_version,created_at) values('snapshot','paper',?1,1,'now')",
    "insert into paper_context_items(snapshot_id,context_item_id,attachment_id,content_sha256,parse_run_id,raw_ref,item_kind,page_index,regions_json,text_content,created_at) values('snapshot','P1-T1','attachment',?1,'parse','text-1','text',0,'[]','Original frozen text.','now')",
    "select id from structured_resources where paper_id='paper' and kind='structuredReading'",
    "update structured_resources set content_json=?2 where id=?1",
    "insert into structured_resource_field_sources(resource_id,revision,field_id,source_snapshot_id) select id,revision,'question','snapshot' from structured_resources where id=?1",
    "update paper_context_items set page_index='not an integer' where context_item_id='P1-T1'",
    "update paper_context_items set page_index=0"
  ]
} as const;
